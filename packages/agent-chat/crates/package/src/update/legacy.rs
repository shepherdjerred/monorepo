//! Pre-worker hosts have no drain API. Fence every SQLite writer while proving
//! the exact lock owner is idle. An attached provider may do unreported work.
#[cfg(target_os = "macos")]
mod arguments;
use anyhow::{Context, Result, ensure};
#[cfg(target_os = "macos")]
use arguments::Arguments;
use rusqlite::{Connection, OpenFlags};
use std::{
    fs::{self, File},
    path::Path,
};
#[cfg(target_os = "macos")]
use std::{
    path::PathBuf,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

pub(super) fn held(state: &Path) -> Result<bool> {
    let lock = match File::open(state.join("host.lock")) {
        Ok(lock) => lock,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e.into()),
    };
    match lock.try_lock() {
        Ok(()) => Ok(false),
        Err(std::fs::TryLockError::WouldBlock) => Ok(true),
        Err(e) => Err(e.into()),
    }
}

#[cfg(target_os = "macos")]
fn owner(state: &Path) -> Result<u32> {
    let out = Command::new("/usr/sbin/lsof")
        .args(["-nP", "-t", "--"])
        .arg(state.join("host.lock"))
        .output()?;
    ensure!(
        out.status.success(),
        "cannot identify legacy host.lock owner"
    );
    let mut owners = std::str::from_utf8(&out.stdout)?.split_whitespace();
    let pid: u32 = owners.next().context("legacy host exited")?.parse()?;
    ensure!(
        pid > 1 && owners.next().is_none(),
        "ambiguous legacy host.lock ownership"
    );
    Ok(pid)
}

fn quiet(db: &Connection, allow_unconfirmed: bool) -> Result<()> {
    let version: u32 = db.query_one("PRAGMA user_version", [], |r| r.get(0))?;
    ensure!(
        (3..=4).contains(&version),
        "legacy database {version} cannot prove all pending decisions"
    );
    let query = if version == 4 {
        concat!(
            "WITH unfinished AS (",
            include_str!("../../../host/src/store/unfinished_activities.sql"),
            "), busy AS (",
            include_str!("../../../host/src/store/busy_workers.sql"),
            ") ",
            "SELECT id FROM chats WHERE ready=0 OR coalesce(json_extract(status,'$.kind'),'') NOT IN ('idle','interrupted',?1) OR json_type(queue)!='array' UNION SELECT chat FROM operations UNION SELECT source FROM forks WHERE done=0 UNION SELECT id FROM busy UNION ",
            include_str!("legacy/unresolved_decisions.sql")
        )
    } else {
        concat!(
            "SELECT id FROM chats WHERE ready=0 OR coalesce(json_extract(status,'$.kind'),'') NOT IN ('idle','interrupted',?1) UNION ",
            include_str!("legacy/unresolved_decisions.sql")
        )
    };
    let mut statement = db.prepare(query)?;
    let ids = statement
        .query_map(
            [if allow_unconfirmed {
                "unconfirmed"
            } else {
                "idle"
            }],
            |r| r.get::<_, String>(0),
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    ensure!(
        ids.is_empty(),
        "legacy host has pending work in chat(s) {}. Complete the turn, approvals and queue before retrying the update",
        ids.join(", ")
    );
    Ok(())
}

pub(super) fn check_offline(state: &Path, allow_unconfirmed: bool) -> Result<()> {
    let path = state.join("host.sqlite3");
    if path.try_exists()? {
        quiet(&Connection::open_with_flags(path,OpenFlags::SQLITE_OPEN_READ_ONLY)?,allow_unconfirmed)
            .context("unmanaged host is offline; resolve unfinished legacy chats in its previous version before switching")?;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub(super) struct Legacy {
    executable: PathBuf,
    state: PathBuf,
    cwd: PathBuf,
    arguments: Arguments,
}

#[cfg(target_os = "macos")]
impl Legacy {
    pub(super) fn stop(state: &Path) -> Result<Self> {
        let pid = owner(state)?;
        let ps = Command::new("/bin/ps")
            .args(["-p", &pid.to_string(), "-o", "comm="])
            .output()?;
        ensure!(
            ps.status.success(),
            "cannot inspect legacy host process {pid}"
        );
        let exe = PathBuf::from(std::str::from_utf8(&ps.stdout)?.trim()).canonicalize()?;
        ensure!(
            exe.is_file() && exe.file_name().is_some_and(|n| n == "agent-chat-host"),
            "lock owner {pid} is not the expected legacy host"
        );
        let output = Command::new("/usr/sbin/lsof")
            .args(["-a", "-p", &pid.to_string(), "-d", "cwd", "-Fn"])
            .output()?;
        let cwd = std::str::from_utf8(&output.stdout)?
            .lines()
            .find_map(|s| s.strip_prefix('n'))
            .map(PathBuf::from)
            .context("cannot identify legacy host working directory")?;
        let arguments = Arguments::read(pid, &cwd)?;
        let db = Connection::open_with_flags(
            state.join("host.sqlite3"),
            OpenFlags::SQLITE_OPEN_READ_WRITE,
        )?;
        db.busy_timeout(Duration::from_secs(3))?;
        db.execute_batch("BEGIN IMMEDIATE")?;
        quiet(&db, false).with_context(|| format!("legacy host {pid} at {}", exe.display()))?;
        let children = Command::new("/usr/bin/pgrep")
            .args(["-P", &pid.to_string()])
            .output()?;
        if children.status.code() != Some(1) {
            let mut statement = db.prepare("SELECT id FROM chats WHERE resume IS NOT NULL")?;
            let chats = statement
                .query_map([], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            anyhow::bail!(
                "legacy host {pid} ({}) has attached subprocesses whose background state cannot be proved idle. Chats with provider sessions: {}. Finish active chats, then exit that legacy host yourself when safe and rerun update",
                exe.display(),
                chats.join(", ")
            );
        }
        ensure!(
            owner(state)? == pid,
            "legacy host changed during verification"
        );
        // Freeze only this positively identified idle legacy process across the
        // last child check. No SQLite mutation can pass the writer fence.
        signal(pid, "STOP")?;
        let finish = (|| {
            let start = Instant::now();
            loop {
                let status = Command::new("/bin/ps")
                    .args(["-p", &pid.to_string(), "-o", "state="])
                    .output()?;
                ensure!(
                    status.status.success(),
                    "legacy coordinator exited during cutover"
                );
                if std::str::from_utf8(&status.stdout)?.trim().contains('T') {
                    break;
                }
                ensure!(
                    start.elapsed() < Duration::from_secs(2),
                    "legacy coordinator did not stop at the cutover fence"
                );
                std::thread::sleep(Duration::from_millis(10));
            }
            ensure!(owner(state)? == pid, "legacy host changed during cutover");
            let children = Command::new("/usr/bin/pgrep")
                .args(["-P", &pid.to_string()])
                .output()?;
            ensure!(
                children.status.code() == Some(1),
                "a provider started during legacy cutover; retry when it has exited"
            );
            signal(pid, "TERM")
        })();
        let resumed = signal(pid, "CONT");
        finish?;
        if held(state)? {
            resumed?;
        }
        let started = Instant::now();
        while held(state)? {
            ensure!(
                started.elapsed() < Duration::from_secs(5),
                "legacy host {pid} did not release its state"
            );
            std::thread::sleep(Duration::from_millis(50));
        }
        drop(db);
        Ok(Self {
            state: state.to_owned(),
            executable: exe,
            cwd,
            arguments,
        })
    }

    pub(super) fn configure(&self, config: &mut super::Config) {
        config.inherit(self.arguments.providers.as_deref(), self.arguments.listen);
    }
    pub(super) fn restore(&self) -> Result<()> {
        let mut command = Command::new(&self.executable);
        command
            .current_dir(&self.cwd)
            .arg("--state-dir")
            .arg(&self.state);
        if let Some(p) = &self.arguments.providers {
            command.arg("--providers").arg(p);
        }
        if let Some(address) = self.arguments.listen {
            command.arg("--listen").arg(address.to_string());
        }
        for project in &self.arguments.project {
            command.arg("--project").arg(project);
        }
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        let started = Instant::now();
        loop {
            if let Ok(host) = super::Host::connect(&self.state)
                && host.runtime().is_ok_and(|v| v.is_none())
            {
                return Ok(());
            }
            ensure!(
                started.elapsed() < Duration::from_secs(10),
                "legacy coordinator did not become healthy after rollback"
            );
            std::thread::sleep(Duration::from_millis(100));
        }
    }
}

#[cfg(target_os = "macos")]
fn signal(pid: u32, signal: &str) -> Result<()> {
    crate::run(Command::new("/bin/kill").args([&format!("-{signal}"), &pid.to_string()]))
}

pub(super) fn schema(state: &Path) -> Result<Option<u32>> {
    let path = state.join("host.sqlite3");
    if !fs::exists(&path)? {
        return Ok(None);
    }
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    Ok(Some(db.query_one("PRAGMA user_version", [], |r| r.get(0))?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_schema_uses_the_exact_decision_lifecycle_instead_of_the_stale_cache() -> Result<()> {
        use serde_json::json;
        let db = Connection::open_in_memory()?;
        db.execute_batch(
            "PRAGMA user_version=3;
            CREATE TABLE chats(id TEXT PRIMARY KEY,ready INTEGER,status TEXT,pending_decision TEXT);
            CREATE TABLE events(chat TEXT,seq INTEGER,body TEXT,PRIMARY KEY(chat,seq));
            INSERT INTO chats VALUES('old',1,'{\"kind\":\"idle\"}','{\"id\":\"approval\"}');",
        )?;
        let record = |seq, body: serde_json::Value| {
            db.execute(
                "INSERT INTO events VALUES('old',?1,?2)",
                rusqlite::params![seq, body.to_string()],
            )
        };
        let request = json!({"type":"decision_requested","decision":{"id":"approval"}});
        assert!(
            quiet(&db, false).is_err(),
            "missing request cannot prove resolution"
        );
        record(1, request.clone())?;
        assert!(quiet(&db, false).is_err(), "unanswered request must block");
        for terminal in [
            "decision_answered",
            "decision_replied",
            "decision_withdrawn",
        ] {
            record(2, json!({"type":terminal,"decision_id":"different"}))?;
            assert!(
                quiet(&db, false).is_err(),
                "unrelated decision resolved the cached one"
            );
            db.execute("DELETE FROM events WHERE seq=2", [])?;
            record(2, json!({"type":terminal,"decision_id":"approval"}))?;
            quiet(&db, false)?;
            db.execute("DELETE FROM events WHERE seq=2", [])?;
        }
        record(2, json!({"type":"turn_finished"}))?;
        quiet(&db, false)?;
        record(3, request)?;
        assert!(
            quiet(&db, false).is_err(),
            "reused request ID borrowed an earlier resolution"
        );
        record(4, json!({"type":"delivery_unconfirmed"}))?;
        assert!(
            quiet(&db, false).is_err(),
            "ambiguous delivery cleared the cutover gate"
        );
        db.execute("DELETE FROM events WHERE seq=4", [])?;
        record(
            4,
            json!({"type":"decision_answered","decision_id":"approval"}),
        )?;
        for status in ["running", "waiting", "unconfirmed"] {
            db.execute(
                "UPDATE chats SET status=?1",
                [json!({"kind":status}).to_string()],
            )?;
            assert!(
                quiet(&db, false).is_err(),
                "active or ambiguous status passed cutover"
            );
        }
        Ok(())
    }
    #[test]
    #[cfg(target_os = "macos")]
    fn pending_legacy_chat_blocks_cutover_and_idle_host_can_then_exit() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let exe = dir.path().join("agent-chat-host");
        let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/legacy.rs");
        crate::run(
            Command::new("rustc")
                .arg("--edition=2024")
                .arg(source)
                .arg("-o")
                .arg(&exe),
        )?;
        let db = Connection::open(dir.path().join("host.sqlite3"))?;
        db.execute_batch("PRAGMA user_version=4;
            CREATE TABLE chats(id TEXT, ready INTEGER, status TEXT, pending_decision TEXT,queue TEXT);
            CREATE TABLE operations(chat TEXT);
            CREATE TABLE search_activity (chat TEXT, latest INTEGER);
            CREATE TABLE events (chat TEXT, seq INTEGER, body TEXT);
            CREATE TABLE forks(source TEXT, done INTEGER);
            INSERT INTO chats VALUES ('archived-pending',1,'{\"kind\":\"waiting\"}','{}','[]');")?;
        let mut child = Command::new(exe)
            .arg("--state-dir")
            .arg(dir.path())
            .spawn()?;
        let exercise = (|| -> Result<()> {
            let start = Instant::now();
            while !dir.path().join("ready").exists() {
                ensure!(
                    start.elapsed() < Duration::from_secs(3),
                    "fixture failed to acquire state"
                );
                std::thread::sleep(Duration::from_millis(10));
            }
            let rejected = Legacy::stop(dir.path())
                .err()
                .context("legacy pending chat was stopped")?;
            ensure!(
                format!("{rejected:#}").contains("archived-pending"),
                "unexpected refusal: {rejected:#}"
            );
            assert!(child.try_wait()?.is_none());
            assert!(held(dir.path())?);
            db.execute(
                "UPDATE chats SET status='{\"kind\":\"idle\"}',pending_decision=NULL",
                [],
            )?;
            Legacy::stop(dir.path())?;
            assert!(!held(dir.path())?);
            Ok(())
        })();
        if child.try_wait()?.is_none() {
            child.kill()?;
        }
        child.wait()?;
        exercise
    }
}
