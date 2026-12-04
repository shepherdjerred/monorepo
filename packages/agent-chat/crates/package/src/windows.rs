mod archive;
#[path = "update/health.rs"]
mod health;
mod integration;
#[path = "update/legacy.rs"]
mod legacy;
mod runtime;
#[path = "../../host/src/identity/windows_directory.rs"]
mod windows_directory;

use anyhow::{Context, Result, ensure};
use archive::{BINARIES, Manifest};
use clap::{Args, Parser};
use health::{Compatibility, Host, Worker};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

const PUBLISHER: &str = "CN=Jerred Shepherd, O=Jerred Shepherd, L=Seattle, S=wa, C=US";

#[derive(Args)]
pub(super) struct Package {
    /// New directory for the standalone installer and its SHA-256 checksum.
    #[arg(long)]
    out: PathBuf,
    /// Sign and timestamp all executables using the repository's release publisher.
    #[arg(long)]
    sign: bool,
    /// Package the WinUI frontend and its private Windows App Runtime.
    #[arg(long)]
    winui: bool,
}

/// Also serves as a stable, argument-preserving PATH forwarder after copying
/// the updater to runtime/bin/agent-chatctl.exe.
pub(super) fn install_if_bundled() -> Result<bool> {
    let executable = std::env::current_exe()?;
    if executable
        .file_name()
        .and_then(|v| v.to_str())
        .is_some_and(|name| name.eq_ignore_ascii_case(BINARIES[3]))
    {
        let runtime = executable
            .parent()
            .and_then(Path::parent)
            .context("invalid CLI launcher location")?;
        let state: Installed = optional(&runtime.join("install.json"))?
            .context("Agent Chat installation is incomplete")?;
        ensure!(valid_id(&state.current), "invalid release identity");
        let code = Command::new(
            runtime
                .join("releases")
                .join(state.current)
                .join(BINARIES[3]),
        )
        .args(std::env::args_os().skip(1))
        .status()?;
        std::process::exit(code.code().unwrap_or(1));
    }
    let mut setup = File::open(&executable)?;
    let Some((start, manifest)) = archive::inspect(&mut setup)? else {
        return Ok(false);
    };
    let options = Install::parse();
    if manifest.signed() {
        integration::verify_signature(&executable)?;
    }
    println!("Installing Agent Chat ({})", signing(manifest.signed()));
    let layout = Layout::open(options.profile.profile_root.as_deref())?;
    let _lock = layout.lock()?;
    recover(&layout)?;
    let id = layout.stage(&mut setup, start, &manifest, options.build_id.as_deref())?;
    let old = layout.installed()?;
    let mut config = old.as_ref().map(|v| v.config.clone()).unwrap_or_default();
    if !options.project.is_empty() {
        config.projects = options
            .project
            .iter()
            .map(fs::canonicalize)
            .collect::<std::io::Result<Vec<_>>>()?;
    }
    if let Some(p) = options.providers {
        config.providers = Some(p.canonicalize()?);
    }
    let previous = old.as_ref().and_then(|v| {
        if v.current == id {
            v.previous.clone()
        } else {
            Some(v.current.clone())
        }
    });
    let next = Installed {
        current: id,
        previous,
        coordinator_task: layout.task.clone(),
        config,
    };
    switch(&layout, old, next, !layout.dev || options.profile.launch)?;
    Ok(true)
}

pub(super) fn rollback(profile: &Profile) -> Result<()> {
    let layout = Layout::open(profile.profile_root.as_deref())?;
    let _lock = layout.lock()?;
    recover(&layout)?;
    let old = layout.installed()?.context("Agent Chat is not installed")?;
    let id = old
        .previous
        .clone()
        .context("no previous installed release")?;
    let next = Installed {
        current: id,
        previous: Some(old.current.clone()),
        coordinator_task: layout.task.clone(),
        config: old.config.clone(),
    };
    switch(&layout, Some(old), next, !layout.dev || profile.launch)
}

fn host_runtime(layout: &Layout, old: &Installed) -> Result<Host> {
    // Reconnect the previously managed coordinator first, including when its
    // job is offline. Its authenticated runtime can prove worker identities.
    if let Ok(host) = Host::connect(&layout.host())
        && let Ok(Some(status)) = host.runtime()
    {
        ensure!(
            status.build_id == old.current,
            "a different coordinator owns this profile"
        );
        return Ok(host);
    }
    integration::apply(layout, "register", old, None)?;
    integration::apply(layout, "start", old, None)?;
    health::wait(&layout.host(), &old.current, &[])?;
    Host::connect(&layout.host())
}
fn stop_coordinator(layout: &Layout, state: &Installed, other: Option<&Installed>) -> Result<()> {
    integration::apply(layout, "stop", state, other)?;
    let start = Instant::now();
    while legacy::held(&layout.host())? {
        ensure!(
            start.elapsed() < Duration::from_secs(15),
            "the coordinator still owns host.lock"
        );
        std::thread::sleep(Duration::from_millis(100));
    }
    Ok(())
}
fn activate(
    layout: &Layout,
    state: &Installed,
    other: Option<&Installed>,
    workers: &[Worker],
) -> Result<()> {
    integration::apply(layout, "register", state, other)?;
    integration::apply(layout, "start", state, other)?;
    health::wait(&layout.host(), &state.current, workers)?;
    integration::publish(layout, state, other)?;
    write_json(&layout.runtime.join("install.json"), state)?;
    Ok(())
}
fn switch(layout: &Layout, old: Option<Installed>, next: Installed, launch: bool) -> Result<()> {
    let candidate = layout.check(&next.current)?;
    if let Some(schema) = legacy::schema(&layout.host())? {
        candidate.database(schema)?;
    }
    layout.pins(&candidate)?;
    let mut host = None;
    let mut workers = Vec::new();
    if let Some(old) = &old {
        candidate.reversible_with(&layout.check(&old.current)?)?;
        let current = host_runtime(layout, old)?;
        let live = current
            .runtime()?
            .context("managed coordinator has no runtime endpoint")?;
        candidate.accepts(&live)?;
        workers = live.workers;
        host = Some(current);
    } else {
        ensure!(
            !legacy::held(&layout.host())?,
            "another host is running in this profile. Finish its conversations and quit that host before installing"
        );
        legacy::check_offline(&layout.host(), false)?;
    }
    let journal = layout.runtime.join("handoff.json");
    let mut handoff = Handoff {
        before: old,
        next,
        workers,
        open: launch,
    };
    write_json(&journal, &handoff)?;
    let result = (|| -> Result<()> {
        if let Some(old) = &handoff.before {
            handoff.open |= integration::close(layout, old)?;
            write_json(&journal, &handoff)?;
        }
        if let Some(current) = host {
            let drained = current.drain()?;
            candidate.accepts(&drained)?;
            handoff.workers = drained.workers;
            write_json(&journal, &handoff)?;
        }
        // Pinned builds may have changed while GUI applications were closing.
        layout.pins(&candidate)?;
        if let Some(old) = &handoff.before {
            stop_coordinator(layout, old, None)?;
        }
        activate(
            layout,
            &handoff.next,
            handoff.before.as_ref(),
            &handoff.workers,
        )?;
        if handoff.open {
            integration::open_gui(layout, &handoff.next)?;
        }
        fs::remove_file(&journal)?;
        Ok(())
    })();
    if let Err(failure) = result {
        if handoff.before.is_some() {
            recover(layout).with_context(|| {
                format!("update failed: {failure:#}; restoring previous release also failed")
            })?;
        } else {
            abandon_initial(layout, &handoff.next).with_context(|| {
                format!("initial installation failed: {failure:#}; cleaning the incomplete installation also failed")
            })?;
        }
        return Err(failure);
    }
    println!(
        "Installed {} in {}",
        handoff.next.current,
        layout.runtime.display()
    );
    Ok(())
}

fn abandon_initial(layout: &Layout, target: &Installed) -> Result<()> {
    let journal = layout.runtime.join("handoff.json");
    if let Ok(host) = Host::connect(&layout.host())
        && let Ok(Some(live)) = host.runtime()
    {
        ensure!(
            live.build_id == target.current,
            "a different coordinator owns this installation"
        );
        if layout
            .installed()?
            .is_some_and(|state| state.current == target.current)
        {
            // The first installation published successfully; a later GUI open
            // failed. Keep the installed, healthy runtime and the Start shortcut.
            fs::remove_file(journal)?;
            return Ok(());
        }
        let drained = host.drain()?;
        if !drained.workers.is_empty() || drained.busy_chats != 0 || drained.active_turns != 0 {
            host.resume()?;
            anyhow::bail!(
                "incomplete installation already owns live chats; keeping its coordinator and recovery record"
            );
        }
    }
    stop_coordinator(layout, target, None)?;
    integration::apply(layout, "unregister", target, None)?;
    // A failed shell publication can have written its shortcut before the
    // install pointer committed. Remove only this exact release's shortcut.
    integration::apply(layout, "discard-shortcut", target, None)?;
    fs::remove_file(journal)?;
    Ok(())
}

fn recover(layout: &Layout) -> Result<()> {
    let journal = layout.runtime.join("handoff.json");
    let Some(handoff): Option<Handoff> = optional(&journal)? else {
        return Ok(());
    };
    layout.validate(&handoff.next)?;
    if let Some(old) = &handoff.before {
        layout.validate(old)?;
        let previous = layout.check(&old.current)?;
        layout.pins(&previous)?;
        let mut original_running = false;
        if let Ok(host) = Host::connect(&layout.host())
            && let Ok(Some(live)) = host.runtime()
        {
            ensure!(
                live.build_id == old.current || live.build_id == handoff.next.current,
                "another coordinator owns this profile"
            );
            previous.accepts(&live)?;
            if live.build_id == old.current {
                // No process switch occurred. Restore the admission gate in
                // place without interrupting the known coordinator a second time.
                health::wait(&layout.host(), &old.current, &handoff.workers)?;
                host.resume()?;
                original_running = true;
            } else {
                host.drain()?;
            }
        }
        if handoff.next.current != old.current {
            integration::close(layout, &handoff.next)?;
        }
        if original_running {
            integration::apply(layout, "register", old, Some(&handoff.next))?;
            integration::publish(layout, old, Some(&handoff.next))?;
            write_json(&layout.runtime.join("install.json"), old)?;
        } else {
            stop_coordinator(layout, &handoff.next, Some(old))?;
            activate(layout, old, Some(&handoff.next), &handoff.workers)?;
        }
        if handoff.open {
            integration::open_gui(layout, old)?;
        }
    } else {
        // The original setup may have crashed with a broken initial build.
        // Discard the uncommitted task so a corrected installer can proceed.
        return abandon_initial(layout, &handoff.next);
    }
    fs::remove_file(journal)?;
    Ok(())
}
pub(super) fn stop(options: &DevProfile) -> Result<()> {
    let layout = Layout::open(Some(&options.profile_root))?;
    let _lock = layout.lock()?;
    recover(&layout)?;
    let state = layout
        .installed()?
        .context("no installed developer release")?;
    if options.gui_only {
        integration::close(&layout, &state)?;
        return Ok(());
    }
    if !options.coordinator_only {
        let host = host_runtime(&layout, &state)?;
        let live = host.drain()?;
        if live.active_turns > 0 || live.busy_chats > 0 {
            host.resume()?;
            anyhow::bail!("developer profile has unfinished work");
        }
        if let Err(e) = integration::close(&layout, &state) {
            host.resume()?;
            return Err(e);
        }
    }
    stop_coordinator(&layout, &state, None)?;
    if !options.coordinator_only {
        crate::run(
            Command::new(layout.release(&state.current)?.join(BINARIES[1]))
                .arg("--stop-workers")
                .arg("--state-dir")
                .arg(layout.host())
                .stdin(Stdio::null()),
        )?;
        integration::apply(&layout, "unregister", &state, None)?;
        integration::apply(&layout, "remove-shortcut", &state, None)?;
    }
    Ok(())
}
#[derive(Args)]
pub(super) struct Profile {
    #[arg(long)]
    profile_root: Option<PathBuf>,
    /// Open the installed GUI even for an isolated profile.
    #[arg(long)]
    launch: bool,
}
#[derive(Args)]
pub(super) struct DevProfile {
    #[arg(long)]
    profile_root: PathBuf,
    #[arg(long, conflicts_with = "gui_only")]
    coordinator_only: bool,
    #[arg(long)]
    gui_only: bool,
}
#[derive(Parser)]
#[command(
    name = "AgentChat-Setup",
    about = "Install or update Agent Chat for the current Windows user"
)]
struct Install {
    #[command(flatten)]
    profile: Profile,
    #[arg(long)]
    project: Vec<PathBuf>,
    #[arg(long)]
    providers: Option<PathBuf>,
    /// Identify a disposable local acceptance build.
    #[arg(long, requires = "profile_root")]
    build_id: Option<String>,
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 96
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<()> {
    let mut f = tempfile::NamedTempFile::new_in(path.parent().context("missing parent")?)?;
    serde_json::to_writer(&mut f, value)?;
    f.flush()?;
    f.as_file().sync_all()?;
    f.persist(path)?;
    Ok(())
}
fn optional<T: DeserializeOwned>(path: &Path) -> Result<Option<T>> {
    match fs::read(path) {
        Ok(data) => Ok(Some(serde_json::from_slice(&data)?)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

pub(super) fn package(options: &Package) -> Result<()> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let dest = std::path::absolute(&options.out)?;
    ensure!(
        !dest.try_exists()?,
        "output already exists: {}",
        dest.display()
    );
    let parent = dest.parent().context("output needs a parent")?;
    fs::create_dir_all(parent)?;
    let work = tempfile::tempdir_in(parent)?;
    let output = work.path().join("output");
    fs::create_dir(&output)?;
    let signer = root.join("../native-release/windows/sign-artifact.ps1");
    let mut build = crate::cargo(&root);
    build.args([
        "build",
        "--release",
        "--locked",
        "--workspace",
        "--bins",
        "--features",
        "agent-chat-host/windows-background",
        "--message-format=json-render-diagnostics",
    ]);
    // Collect only runtime files produced for this build. An existing Cargo
    // profile directory can contain DLLs from unrelated feature combinations.
    let target = options.winui.then(tempfile::tempdir).transpose()?;
    if let Some(target) = &target {
        build.args(["--features", "agent-chat/winui", "--target-dir"]);
        build.arg(target.path());
    }
    let binaries = crate::build_binaries(&mut build)?;
    for (target, name) in [
        ("agent-chat", BINARIES[0]),
        ("agent-chat-host", BINARIES[1]),
        ("agent-chatctl", BINARIES[3]),
        ("agent-chat-package", BINARIES[4]),
    ] {
        let exe = binaries
            .get(target)
            .with_context(|| format!("Cargo returned no {target} executable"))?;
        fs::copy(exe, work.path().join(name))?;
    }
    fs::copy(work.path().join(BINARIES[1]), work.path().join(BINARIES[2]))?;
    if options.sign {
        for name in BINARIES {
            integration::script(&signer, &work.path().join(name))?;
        }
    }
    let setup = output.join("AgentChat-Setup.exe");
    let stub = binaries
        .get("agent-chat-package")
        .context("installer stub missing")?;
    if options.winui {
        let runtime_dir = binaries
            .get("agent-chat")
            .and_then(|exe| exe.parent())
            .context("WinUI build directory missing")?;
        let assets = runtime::stage(runtime_dir, work.path())?;
        archive::bundle_with_assets(stub, work.path(), &setup, options.sign, &assets)?;
    } else {
        archive::bundle(stub, work.path(), &setup, options.sign)?;
    }
    if options.sign {
        integration::script(&signer, &setup)?;
    }
    let digest = archive::hash(&mut File::open(&setup)?)?;
    fs::write(
        output.join("AgentChat-Setup.exe.sha256"),
        format!("{digest}  AgentChat-Setup.exe\n"),
    )?;
    fs::rename(output, &dest)?;
    println!(
        "{}  {digest} ({})",
        dest.join("AgentChat-Setup.exe").display(),
        signing(options.sign)
    );
    Ok(())
}
fn signing(signed: bool) -> &'static str {
    if signed {
        "Authenticode verified"
    } else {
        "unsigned personal build"
    }
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
struct Config {
    projects: Vec<PathBuf>,
    providers: Option<PathBuf>,
}
#[derive(Clone, Deserialize, Serialize)]
struct Installed {
    current: String,
    previous: Option<String>,
    coordinator_task: String,
    config: Config,
}
#[derive(Deserialize, Serialize)]
struct Handoff {
    before: Option<Installed>,
    next: Installed,
    workers: Vec<Worker>,
    open: bool,
}
struct Layout {
    root: PathBuf,
    runtime: PathBuf,
    task: String,
    tag: String,
    dev: bool,
    _private: File,
}
impl Layout {
    fn open(dev: Option<&Path>) -> Result<Self> {
        let prod = dirs::data_local_dir()
            .context("cannot locate LocalAppData")?
            .join("agent-chat");
        let root = dev.unwrap_or(&prod);
        ensure!(
            root.is_absolute() && root.parent().is_some(),
            "choose an absolute per-user profile directory"
        );
        fs::create_dir_all(root)?;
        let root = root.canonicalize()?;
        if dev.is_some() {
            let prod = prod
                .parent()
                .context("LocalAppData")?
                .canonicalize()?
                .join("agent-chat");
            ensure!(
                !root.starts_with(&prod) && !prod.starts_with(&root),
                "choose a profile outside the personal installation"
            );
        }
        let runtime = root.join("runtime");
        let private = windows_directory::open_private(&runtime)?;
        let hash = hex::encode(Sha256::digest(root.as_os_str().as_encoded_bytes()));
        let tag = hash[..16].to_string();
        Ok(Self {
            root,
            runtime,
            task: format!("AgentChat-Coordinator-{tag}"),
            tag,
            dev: dev.is_some(),
            _private: private,
        })
    }
    fn lock(&self) -> Result<File> {
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(self.runtime.join("update.lock"))?;
        lock.try_lock()
            .context("another install or update is in progress")?;
        Ok(lock)
    }
    fn host(&self) -> PathBuf {
        self.root.join("host")
    }
    fn release(&self, id: &str) -> Result<PathBuf> {
        ensure!(valid_id(id), "invalid installed build identity");
        Ok(self.runtime.join("releases").join(id))
    }
    fn installed(&self) -> Result<Option<Installed>> {
        let data: Option<Installed> = optional(&self.runtime.join("install.json"))?;
        if let Some(value) = &data {
            self.validate(value)?;
        }
        Ok(data)
    }
    fn validate(&self, value: &Installed) -> Result<()> {
        ensure!(
            value.coordinator_task == self.task
                && valid_id(&value.current)
                && value.previous.as_deref().is_none_or(valid_id),
            "invalid installed release state"
        );
        Ok(())
    }
    fn check(&self, id: &str) -> Result<Compatibility> {
        let dir = self.release(id)?;
        let manifest = Manifest::read(&dir)?;
        ensure!(
            (self.dev && !manifest.signed() || manifest.id()? == id)
                && fs::read_to_string(dir.join("build-id"))? == id,
            "release identity mismatch"
        );
        manifest.verify(&dir)?;
        Compatibility::read(&dir.join(BINARIES[1]), id)
    }
    fn pins(&self, next: &Compatibility) -> Result<()> {
        #[derive(Deserialize)]
        struct Pin {
            executable: PathBuf,
            build_id: String,
        }
        let dir = self.host().join("workers");
        if !dir.try_exists()? {
            return Ok(());
        }
        let mut checked = std::collections::HashSet::new();
        for file in fs::read_dir(dir)? {
            let path = file?.path();
            ensure!(
                !path.extension().is_some_and(|v| v == "upgrade"),
                "a worker upgrade must settle before changing coordinators"
            );
            if !path.extension().is_some_and(|v| v == "json") {
                continue;
            }
            let pin: Pin = serde_json::from_reader(File::open(path)?)?;
            let expected = self
                .release(&pin.build_id)?
                .join(BINARIES[2])
                .canonicalize()?;
            ensure!(
                pin.executable == expected,
                "worker pinned outside this installation"
            );
            if checked.insert(pin.build_id.clone()) {
                next.adopts(&self.check(&pin.build_id)?)?;
            }
        }
        Ok(())
    }
    fn stage(
        &self,
        setup: &mut File,
        start: u64,
        manifest: &Manifest,
        override_id: Option<&str>,
    ) -> Result<String> {
        let digest = manifest.id()?;
        let id = override_id.unwrap_or(&digest);
        ensure!(
            override_id.is_none() || self.dev && !manifest.signed(),
            "only isolated unsigned builds can have a test identity"
        );
        let target = self.release(id)?;
        let parent = target.parent().context("release parent")?;
        fs::create_dir_all(parent)?;
        let stage = tempfile::tempdir_in(parent)?;
        archive::extract(setup, start, manifest, stage.path())?;
        if manifest.signed() {
            for name in BINARIES {
                integration::verify_signature(&stage.path().join(name))?;
            }
        }
        fs::write(stage.path().join("build-id"), id)?;
        if target.try_exists()? {
            ensure!(
                Manifest::read(&target)?.id()? == digest,
                "build ID already identifies different contents"
            );
            manifest.verify(&target)?;
        } else {
            fs::rename(stage.path(), &target)?;
        }
        Ok(id.into())
    }
}
