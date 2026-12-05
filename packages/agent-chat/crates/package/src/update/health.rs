use anyhow::{Context, Result, ensure};
use reqwest::{Certificate, blocking::Client, redirect::Policy};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    net::IpAddr,
    path::Path,
    process::Command,
    time::{Duration, Instant},
};
use url::Url;

#[cfg(target_os = "macos")]
use std::{collections::HashMap, path::PathBuf};

#[cfg(all(test, target_os = "macos"))]
mod acceptance;
#[cfg(all(test, windows))]
#[path = "../windows/acceptance.rs"]
mod windows_acceptance;

#[derive(Deserialize)]
pub(super) struct Compatibility {
    pub build_id: String,
    coordinator_protocol: u32,
    worker_protocol_min: u32,
    worker_protocol_max: u32,
    schema_min: u32,
    schema_max: u32,
}

#[derive(Clone, Debug, Deserialize, serde::Serialize, Eq, PartialEq)]
pub(super) struct Worker {
    chat_id: String,
    build_id: String,
    protocol: u32,
    pid: u32,
}

#[cfg(target_os = "macos")]
#[derive(Deserialize)]
struct Pin {
    executable: PathBuf,
    build_id: String,
}

/// Even an offline coordinator can own old worker builds. Resolve only pins
/// inside this installation; never execute a path accepted from a chat.
#[cfg(target_os = "macos")]
pub(super) fn pinned(
    paths: &super::Paths,
    candidate: &Compatibility,
    offline: bool,
    domain: &str,
) -> Result<Vec<Worker>> {
    let dir = paths.host.join("workers");
    if !dir.try_exists()? {
        return Ok(Vec::new());
    }
    let canonical = paths.host.canonicalize()?;
    let namespace = hex::encode(Sha256::digest(canonical.as_os_str().as_encoded_bytes()));
    let mut known = HashMap::new();
    let mut live = Vec::new();
    for entry in fs::read_dir(dir)? {
        let path = entry?.path();
        ensure!(
            path.extension().is_none_or(|s| s != "upgrade"),
            "a chat worker upgrade is in progress. Reconnect the previous coordinator so it can finish before updating"
        );
        if path.extension().is_none_or(|s| s != "json") {
            continue;
        }
        let chat = path
            .file_stem()
            .and_then(|s| s.to_str())
            .context("invalid worker filename")?;
        ensure!(
            uuid::Uuid::parse_str(chat).is_ok_and(|id| id.to_string() == chat),
            "invalid pinned chat identifier"
        );
        let pin: Pin = serde_json::from_slice(&fs::read(&path)?)?;
        ensure!(super::valid_id(&pin.build_id), "invalid worker build ID");
        let exe = paths.release(&pin.build_id).join("agent-chat-worker");
        ensure!(
            pin.executable == exe && exe.canonicalize()? == exe,
            "chat {chat} references a worker outside this installation"
        );
        if !known.contains_key(&pin.build_id) {
            super::verify_binaries(&paths.release(&pin.build_id))?;
            known.insert(
                pin.build_id.clone(),
                Compatibility::read(&exe, &pin.build_id)?,
            );
        }
        let compat = &known[&pin.build_id];
        candidate.adopts(compat)?;
        if !offline {
            continue;
        }
        let label = format!("{domain}/org.agentchat.worker.{}.{chat}", &namespace[..16]);
        let print = Command::new("/bin/launchctl")
            .args(["print", &label])
            .output()?;
        let lock = fs::File::open(path.with_extension("lock"));
        let held = match lock.as_ref().map(|f| f.try_lock()) {
            Ok(Ok(())) => false,
            Ok(Err(std::fs::TryLockError::WouldBlock)) => true,
            Ok(Err(e)) => return Err(e.into()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
            Err(e) => return Err(anyhow::anyhow!("cannot check chat {chat} ownership: {e}")),
        };
        let report = std::str::from_utf8(&print.stdout)?;
        if !print.status.success() {
            ensure!(
                !held
                    && (matches!(print.status.code(), Some(3 | 113))
                        || String::from_utf8_lossy(&print.stderr)
                            .contains("Could not find service")),
                "cannot verify worker ownership for chat {chat}"
            );
            continue;
        }
        ensure!(
            report
                .lines()
                .any(|l| l.trim().strip_prefix("program = ") == exe.to_str()),
            "unexpected launchd worker executable for {chat}"
        );
        if let Some(pid) = report
            .lines()
            .find_map(|l| l.trim().strip_prefix("pid = "))
            .map(str::parse::<u32>)
            .transpose()?
        {
            live.push(Worker {
                chat_id: chat.to_owned(),
                build_id: pin.build_id,
                pid,
                protocol: compat.worker_protocol_max,
            });
        } else {
            ensure!(!held, "chat {chat} is owned by an unverified worker");
        }
    }
    Ok(live)
}

#[derive(Deserialize)]
pub(super) struct Runtime {
    pub build_id: String,
    coordinator_protocol: u32,
    worker_protocol_min: u32,
    worker_protocol_max: u32,
    schema_version: u32,
    pub workers: Vec<Worker>,
    pub active_turns: usize,
    #[serde(default)]
    pub busy_chats: usize,
}

impl Compatibility {
    pub(super) fn adopts(&self, worker: &Compatibility) -> Result<()> {
        ensure!(
            self.worker_protocol_min <= worker.worker_protocol_min
                && self.worker_protocol_max >= worker.worker_protocol_max,
            "worker build {} has an incompatible protocol",
            worker.build_id
        );
        worker.database(self.schema_max)?;
        Ok(())
    }
    pub(super) fn read(exe: &Path, expected: &str) -> Result<Self> {
        let output = Command::new(exe).arg("--print-compatibility").output()?;
        ensure!(
            output.status.success(),
            "{} cannot declare compatibility",
            exe.display()
        );
        let compat: Self = serde_json::from_slice(&output.stdout)?;
        ensure!(
            compat.build_id == expected,
            "binary build identity disagrees with release {expected}"
        );
        ensure!(
            compat.worker_protocol_min <= compat.worker_protocol_max
                && compat.schema_min <= compat.schema_max,
            "invalid compatibility range"
        );
        Ok(compat)
    }
    pub(super) fn database(&self, version: u32) -> Result<()> {
        ensure!(
            (self.schema_min..=self.schema_max).contains(&version),
            "database schema {version} is outside the release's compatible range {}–{}",
            self.schema_min,
            self.schema_max
        );
        Ok(())
    }
    pub(super) fn accepts(&self, live: &Runtime) -> Result<()> {
        self.database(live.schema_version)?;
        ensure!(
            self.coordinator_protocol == live.coordinator_protocol,
            "incompatible coordinator protocol"
        );
        ensure!(
            (live.worker_protocol_min..=live.worker_protocol_max)
                .contains(&self.worker_protocol_max),
            "previous coordinator cannot adopt workers from this release during rollback"
        );
        for worker in &live.workers {
            ensure!(
                (self.worker_protocol_min..=self.worker_protocol_max).contains(&worker.protocol),
                "incompatible worker protocol {} in chat {}",
                worker.protocol,
                worker.chat_id
            );
        }
        Ok(())
    }
    /// A candidate can open the old database and still migrate it beyond the
    /// previous executable's range. Refuse that update before pausing traffic.
    pub(super) fn reversible_with(&self, previous: &Self) -> Result<()> {
        previous.database(self.schema_max)?;
        ensure!(
            self.coordinator_protocol == previous.coordinator_protocol,
            "previous coordinator protocol cannot support rollback"
        );
        ensure!(
            (previous.worker_protocol_min..=previous.worker_protocol_max)
                .contains(&self.worker_protocol_max),
            "previous coordinator cannot adopt candidate workers"
        );
        Ok(())
    }
}

#[derive(Deserialize)]
struct Discovery {
    url: String,
    certificate_sha256: String,
    token: String,
}
#[derive(Deserialize)]
struct Trust {
    certificate: Vec<u8>,
}

pub(super) struct Host {
    http: Client,
    endpoint: Url,
    token: String,
}

impl Host {
    pub(super) fn connect(state: &Path) -> Result<Self> {
        let discovery: Discovery =
            serde_json::from_slice(&fs::read(state.join("connection.json"))?)?;
        let trust: Trust = serde_json::from_slice(&fs::read(state.join("identity.json"))?)?;
        ensure!(
            hex::encode(Sha256::digest(&trust.certificate)) == discovery.certificate_sha256,
            "host identity differs from discovery"
        );
        let endpoint = Url::parse(&discovery.url)?;
        ensure!(
            endpoint.scheme() == "https"
                && endpoint
                    .host_str()
                    .and_then(|s| s.trim_matches(['[', ']']).parse::<IpAddr>().ok())
                    .is_some_and(|ip| ip.is_loopback())
                && endpoint.username().is_empty()
                && endpoint.password().is_none(),
            "local coordinator must use loopback HTTPS"
        );
        let http = Client::builder()
            .tls_certs_only([Certificate::from_der(&trust.certificate)?])
            .https_only(true)
            .no_proxy()
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(1))
            .timeout(Duration::from_secs(10))
            .build()?;
        Ok(Self {
            http,
            endpoint,
            token: discovery.token,
        })
    }
    pub(super) fn runtime(&self) -> Result<Option<Runtime>> {
        let response = self
            .http
            .get(self.endpoint.join("/v1/runtime")?)
            .bearer_auth(&self.token)
            .send()?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            self.http
                .get(self.endpoint.join("/v1/hosts/current")?)
                .bearer_auth(&self.token)
                .send()?
                .error_for_status()?;
            Ok(None)
        } else {
            Ok(Some(response.error_for_status()?.json()?))
        }
    }
    pub(super) fn drain(&self) -> Result<Runtime> {
        Ok(self
            .http
            .post(self.endpoint.join("/v1/runtime/drain")?)
            .bearer_auth(&self.token)
            .send()?
            .error_for_status()?
            .json()?)
    }
    pub(super) fn resume(&self) -> Result<()> {
        self.http
            .post(self.endpoint.join("/v1/runtime/resume")?)
            .bearer_auth(&self.token)
            .send()?
            .error_for_status()?;
        Ok(())
    }
}

pub(super) fn wait(state: &Path, expected: &str, workers: &[Worker]) -> Result<Runtime> {
    let started = Instant::now();
    loop {
        let result = (|| {
            let live = Host::connect(state)?
                .runtime()?
                .context("legacy host is still serving")?;
            ensure!(
                live.build_id == expected,
                "expected coordinator {expected}, found {}",
                live.build_id
            );
            for worker in workers {
                ensure!(
                    live.workers
                        .iter()
                        .any(|actual| actual.chat_id == worker.chat_id
                            && actual.pid == worker.pid
                            && actual.build_id == worker.build_id),
                    "chat {} has not reattached to its original worker (pid {})",
                    worker.chat_id,
                    worker.pid
                );
            }
            Ok(live)
        })();
        if result.is_ok() || started.elapsed() >= Duration::from_secs(20) {
            return result;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}
