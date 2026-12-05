mod gui;
mod health;
mod legacy;
mod recovery;
mod service;

use anyhow::{Context, Result, bail, ensure};
use clap::Args;
use health::{Compatibility, Host, Worker};
use service::{Config, Service};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    os::unix::{
        ffi::OsStrExt,
        fs::{DirBuilderExt, MetadataExt, symlink},
    },
    path::{Path, PathBuf},
    process::Command,
};
use tempfile::{NamedTempFile, TempDir};

#[derive(Args)]
pub(super) struct Profile {
    /// Separate the database, LaunchAgent, binaries and GUI from the installed profile.
    #[arg(long)]
    profile_root: Option<PathBuf>,
    /// Also launch the GUI in a disposable profile; production opens automatically.
    #[arg(long)]
    launch: bool,
}
#[derive(Args)]
pub(super) struct DevProfile {
    #[arg(long)]
    profile_root: PathBuf,
    /// Leave all worker jobs running while taking only the coordinator offline.
    #[arg(long)]
    coordinator_only: bool,
    /// Ask only the GUI in this development profile to save and quit.
    #[arg(long, conflicts_with = "coordinator_only")]
    gui_only: bool,
}

#[derive(Args)]
pub(super) struct Options {
    #[command(flatten)]
    profile: Profile,
    /// Use an already-built, signed Agent Chat.app.
    #[arg(long)]
    bundle: Option<PathBuf>,
    /// Signing identity for builds and isolated profile customization.
    #[arg(long)]
    sign: Option<String>,
    /// Optional projects to register in the managed host.
    #[arg(long)]
    project: Vec<PathBuf>,
    /// Local ACP provider configuration to preserve across updates and login.
    #[arg(long)]
    providers: Option<PathBuf>,
    /// Give an isolated test build a specific identity.
    #[arg(long, requires = "profile_root")]
    build_id: Option<String>,
}

struct Paths {
    runtime: PathBuf,
    host: PathBuf,
    app: PathBuf,
    plist: PathBuf,
    label: String,
    dev: Option<PathBuf>,
}
impl Paths {
    fn new(profile: Option<&Path>) -> Result<Self> {
        let home = dirs::home_dir().context("cannot identify home directory")?;
        let production = dirs::data_local_dir()
            .context("cannot identify application support directory")?
            .join("agent-chat");
        let mut label = String::from("com.shepherdjerred.agentchat.host");
        let (root, apps, agents, dev) = if let Some(p) = profile {
            ensure!(p.is_absolute(), "--profile-root must be absolute");
            let p = private_dir(p)?;
            ensure!(
                !production.starts_with(&p)
                    && !p.starts_with(&production)
                    && !p.starts_with(home.join("Library/LaunchAgents"))
                    && !p.starts_with(home.join("Applications")),
                "choose an isolated profile outside the production installation"
            );
            let digest = hex::encode(Sha256::digest(p.as_os_str().as_bytes()));
            label.push_str(&format!(".dev.{}", &digest[..16]));
            (
                p.clone(),
                p.join("Applications"),
                p.join("LaunchAgents"),
                Some(p),
            )
        } else {
            (
                production,
                home.join("Applications"),
                home.join("Library/LaunchAgents"),
                None,
            )
        };
        let runtime = private_dir(&root.join("runtime"))?;
        fs::create_dir_all(&apps)?;
        fs::create_dir_all(&agents)?;
        private_dir(&runtime.join("releases"))?;
        let plist = agents.join(format!("{label}.plist"));
        Ok(Self {
            runtime,
            host: root.join("host"),
            app: apps.join(gui::NAME),
            plist,
            label,
            dev,
        })
    }
    fn lock(&self) -> Result<File> {
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.runtime.join("update.lock"))?;
        lock.try_lock().context("another update is running")?;
        Ok(lock)
    }
    fn link(&self, name: &str) -> Result<Option<String>> {
        let target = match fs::read_link(self.runtime.join(name)) {
            Ok(target) => target,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.into()),
        };
        let id = target
            .file_name()
            .and_then(|s| s.to_str())
            .context("invalid installed release link")?;
        ensure!(
            valid_id(id) && target == Path::new("releases").join(id),
            "unrecognized {name} release link"
        );
        Ok(Some(id.to_owned()))
    }
    fn point(&self, name: &str, id: &str) -> Result<()> {
        ensure!(valid_id(id), "invalid release id");
        let tmp = tempfile::tempdir_in(&self.runtime)?;
        let link = tmp.path().join("link");
        symlink(Path::new("releases").join(id), &link)?;
        fs::rename(link, self.runtime.join(name))?;
        File::open(&self.runtime)?.sync_all()?;
        Ok(())
    }
    fn release(&self, id: &str) -> PathBuf {
        self.runtime.join("releases").join(id)
    }
}

fn private_dir(path: &Path) -> Result<PathBuf> {
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(path)?;
    let metadata = fs::symlink_metadata(path)?;
    // SAFETY: geteuid reads this process's effective user ID and takes no pointers.
    #[expect(unsafe_code, reason = "read the effective user ID through libc")]
    let owner = unsafe { libc::geteuid() };
    ensure!(
        metadata.is_dir() && metadata.uid() == owner && metadata.mode() & 0o022 == 0,
        "{} must be an owned directory writable only by this user",
        path.display()
    );
    Ok(path.canonicalize()?)
}
fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 96
        && !id.starts_with('.')
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}
fn atomic_write(path: &Path, data: &[u8]) -> Result<()> {
    let parent = path.parent().context("file lacks parent directory")?;
    let mut tmp = NamedTempFile::new_in(parent)?;
    tmp.write_all(data)?;
    tmp.as_file().sync_all()?;
    tmp.persist(path)?;
    File::open(parent)?.sync_all()?;
    Ok(())
}

fn signature(bundle: &Path) -> Result<String> {
    let mut hash = Sha256::new();
    for path in [
        "Contents/Info.plist",
        "Contents/_CodeSignature/CodeResources",
        "Contents/MacOS/AgentChat",
        "Contents/MacOS/agent-chat-host",
        "Contents/MacOS/agent-chat-worker",
    ]
    .into_iter()
    .chain(
        bundle
            .join("Contents/MacOS/agent-chatctl")
            .is_file()
            .then_some("Contents/MacOS/agent-chatctl"),
    ) {
        let mut file = File::open(bundle.join(path))
            .with_context(|| format!("missing bundle component {path}"))?;
        hash.update(file.metadata()?.len().to_le_bytes());
        let mut buf = [0; 65536];
        loop {
            let n = file.read(&mut buf)?;
            if n == 0 {
                break;
            }
            hash.update(&buf[..n]);
        }
    }
    Ok(hex::encode(hash.finalize()))
}

fn stage(paths: &Paths, options: &Options, temporary: &TempDir) -> Result<String> {
    let source = if let Some(bundle) = &options.bundle {
        bundle.canonicalize()?
    } else {
        let out = temporary.path().join("package");
        crate::package_bundle(&crate::Package {
            out: out.clone(),
            sign: options.sign.clone(),
        })?;
        out.join(gui::NAME)
    };
    gui::verify(&source)?;
    let hash = signature(&source)?;
    let id = options.build_id.as_deref().unwrap_or(&hash);
    ensure!(valid_id(id), "invalid release identifier");
    let dest = paths.release(id);
    if dest.try_exists()? {
        ensure!(
            fs::read_to_string(dest.join("source-sha256"))? == hash,
            "release ID already exists with different binaries"
        );
        verify_release(&dest, id)?;
        return Ok(id.into());
    }
    let staged = temporary.path().join("release");
    fs::create_dir(&staged)?;
    let bundle = staged.join(gui::NAME);
    gui::copy(&source, &bundle)?;
    if let Some(dev) = &paths.dev {
        crate::run(
            Command::new("/usr/bin/plutil")
                .args(["-replace", "AgentChatProfileRoot", "-string"])
                .arg(dev)
                .arg(bundle.join("Contents/Info.plist")),
        )?;
        crate::sign(&bundle, options.sign.as_deref())?;
    }
    let has_cli = bundle.join("Contents/MacOS/agent-chatctl").is_file();
    for file in ["agent-chat-host", "agent-chat-worker"]
        .into_iter()
        .chain(has_cli.then_some("agent-chatctl"))
    {
        fs::copy(bundle.join("Contents/MacOS").join(file), staged.join(file))?;
    }
    fs::write(staged.join("build-id"), id)?;
    fs::write(staged.join("source-sha256"), hash.as_bytes())?;
    verify_release(&staged, id)?;
    fs::rename(staged, dest)?;
    Ok(id.into())
}

fn verify_release(path: &Path, id: &str) -> Result<Compatibility> {
    verify_binaries(path)?;
    let worker = Compatibility::read(&path.join("agent-chat-worker"), id)?;
    let coordinator = Compatibility::read(&path.join("agent-chat-host"), id)?;
    coordinator.adopts(&worker)?;
    Ok(coordinator)
}

fn verify_binaries(path: &Path) -> Result<()> {
    gui::verify(&path.join(gui::NAME))?;
    // Previously installed (and rollback) bundles predate the messaging CLI.
    let sealed_cli = path.join(gui::NAME).join("Contents/MacOS/agent-chatctl");
    for name in ["agent-chat-host", "agent-chat-worker"]
        .into_iter()
        .chain(sealed_cli.is_file().then_some("agent-chatctl"))
    {
        let binary = path.join(name);
        let sealed = path.join(gui::NAME).join("Contents/MacOS").join(name);
        ensure!(
            fs::read(&binary)? == fs::read(sealed)?,
            "{name} differs from its signed bundle"
        );
    }
    Ok(())
}

pub(super) fn install(options: Options) -> Result<()> {
    let paths = Paths::new(options.profile.profile_root.as_deref())?;
    let _lock = paths.lock()?;
    recovery::Handoff::recover(&paths)?;
    let tmp = tempfile::tempdir_in(&paths.runtime)?;
    let id = stage(&paths, &options, &tmp)?;
    let config = Config::load(&paths, &options.project, options.providers.as_deref())?;
    activate(
        &paths,
        &id,
        config,
        options.profile.launch || paths.dev.is_none(),
    )
}

pub(super) fn rollback(profile: Profile) -> Result<()> {
    let paths = Paths::new(profile.profile_root.as_deref())?;
    let _lock = paths.lock()?;
    recovery::Handoff::recover(&paths)?;
    let id = paths
        .link("previous")?
        .context("no previous compatible release")?;
    let config = Config::load(&paths, &[], None)?;
    activate(&paths, &id, config, profile.launch || paths.dev.is_none())
}

fn activate(paths: &Paths, id: &str, mut config: Config, launch: bool) -> Result<()> {
    let release = paths.release(id);
    let compat = verify_release(&release, id)?;
    let previous = paths.link("current")?;
    if let Some(old) = &previous {
        let prior = verify_release(&paths.release(old), old)?;
        compat.reversible_with(&prior)?;
    }
    let service = Service::new(paths)?;
    let loaded = service.loaded()?;
    let old_plist = if paths.plist.try_exists()? {
        let plist = fs::read_to_string(&paths.plist)?;
        ensure!(
            plist.contains(&format!("<string>{}</string>", paths.label))
                && plist.contains("agent-chat-host</string>"),
            "unexpected existing LaunchAgent at {}",
            paths.plist.display()
        );
        Some(plist)
    } else {
        None
    };
    if paths.app.try_exists()? {
        gui::verify(&paths.app)?;
    }
    let mut plist = config.plist(paths)?;
    if let Some(schema) = legacy::schema(&paths.host)? {
        compat.database(schema)?;
    }
    let staged = tempfile::tempdir_in(
        paths
            .app
            .parent()
            .context("invalid installation directory")?,
    )?;
    let staged_app = staged.path().join(gui::NAME);
    gui::copy(&release.join(gui::NAME), &staged_app)?;
    gui::verify(&staged_app)?;
    let held = legacy::held(&paths.host)?;
    if !held && previous.is_none() {
        legacy::check_offline(&paths.host, false)?;
    }
    let host = held.then(|| Host::connect(&paths.host)).transpose()?;
    let runtime = host.as_ref().map(Host::runtime).transpose()?.flatten();
    let mut workers: Vec<Worker> =
        health::pinned(paths, &compat, runtime.is_none(), service.domain())?;
    if let Some(live) = &runtime {
        ensure!(
            loaded && previous.as_deref() == Some(&live.build_id),
            "serving coordinator is not the selected managed release"
        );
        compat.accepts(live)?;
        if live.build_id == id
            && old_plist.as_ref() == Some(&plist)
            && paths.app.try_exists()?
            && signature(&paths.app)? == signature(&staged_app)?
        {
            // Also recovers a previous invocation interrupted after drain but
            // before switching the release. No process restart is needed.
            if let Some(host) = &host {
                host.resume()?;
            }
            if launch {
                gui::open_if_needed(&paths.app)?;
            }
            config.save(paths)?;
            println!(
                "Already installed release {id} ({} attached workers)",
                live.workers.len()
            );
            return Ok(());
        }
    } else if loaded {
        ensure!(
            !held,
            "the loaded LaunchAgent does not expose a supported runtime endpoint"
        );
    }
    let mut old_host = None;
    let mut drained = false;
    let mut activated = false;
    let mut installed = false;
    let mut reopen = false;
    if let (Some(old), Some(plist)) = (&previous, &old_plist)
        && paths.runtime.join("service.json").try_exists()?
    {
        let expected = runtime
            .as_ref()
            .map_or(workers.as_slice(), |live| live.workers.as_slice());
        recovery::Handoff::record(paths, old, id, plist, expected)?;
    }
    let switch = (|| {
        if let (Some(host), Some(_)) = (&host, &runtime) {
            // If a response is lost after admission, the error path still clears drain.
            drained = true;
            let quiet = host.drain()?;
            compat.accepts(&quiet)?;
            health::pinned(paths, &compat, false, service.domain())?;
            workers = quiet.workers;
        } else if held {
            old_host = Some(legacy::Legacy::stop(&paths.host)?);
            if let Some(old) = &old_host {
                old.configure(&mut config);
                plist = config.plist(paths)?;
            }
        }
        activated = true;
        if !paths.runtime.join("service.json").try_exists()? {
            atomic_write(
                &paths.runtime.join("initial-config.json"),
                &serde_json::to_vec(&config)?,
            )?;
        }
        paths.point("current", id)?;
        service.start(&plist)?;
        let live = health::wait(&paths.host, id, &workers)?;
        reopen = gui::close(&paths.app)?;
        gui::exchange(&staged_app, &paths.app)?;
        installed = true;
        if launch || reopen {
            gui::open(&paths.app)?;
        }
        if let Some(old) = &previous
            && old != id
        {
            paths.point("previous", old)?;
        }
        config.save(paths)?;
        recovery::Handoff::clear(paths)?;
        println!(
            "Installed {}\nRelease {id}, {} reattached workers, {} active turns\nLaunchAgent {}",
            paths.app.display(),
            live.workers.len(),
            live.active_turns,
            paths.label
        );
        Ok(())
    })();
    if let Err(error) = switch {
        let restore = (|| -> Result<()> {
            if installed {
                gui::close(&paths.app)?;
                if staged_app.exists() {
                    gui::exchange(&staged_app, &paths.app)?;
                } else {
                    fs::rename(&paths.app, &staged_app)?;
                }
            }
            if activated {
                service.unload()?;
                if let Some(old) = &previous {
                    paths.point("current", old)?;
                    if let Some(plist) = &old_plist {
                        service.start(plist)?;
                        health::wait(&paths.host, old, &workers)?;
                    }
                } else if paths.runtime.join("current").is_symlink() {
                    fs::remove_file(paths.runtime.join("current"))?;
                }
                match &old_plist {
                    Some(plist) => atomic_write(&paths.plist, plist.as_bytes())?,
                    None if paths.plist.try_exists()? => fs::remove_file(&paths.plist)?,
                    None => (),
                }
            }
            if let Some(old) = old_host {
                old.restore()?;
            } else if drained
                && !activated
                && let Some(host) = host
            {
                host.resume()?;
            }
            if reopen {
                gui::open(&paths.app)?;
            }
            recovery::Handoff::clear(paths)?;
            Ok(())
        })();
        return match restore {
            Ok(()) => Err(error),
            Err(restore) => Err(anyhow::anyhow!(
                "update failed: {error:#}; rollback failed: {restore:#}"
            )),
        };
    }
    Ok(())
}

pub(super) fn stop(profile: DevProfile) -> Result<()> {
    let paths = Paths::new(Some(&profile.profile_root))?;
    let _lock = paths.lock()?;
    ensure!(paths.dev.is_some(), "stop requires an isolated profile");
    if profile.gui_only {
        gui::close(&paths.app)?;
        return Ok(());
    }
    let service = Service::new(&paths)?;
    if profile.coordinator_only {
        return service.unload();
    }
    if service.loaded()? && legacy::held(&paths.host)? {
        let host = Host::connect(&paths.host)?;
        let live = host.drain()?;
        if live.active_turns > 0 || live.busy_chats > 0 {
            host.resume()?;
            bail!(
                "complete the remaining work before stopping this disposable profile ({} active turns, {} busy chats)",
                live.active_turns,
                live.busy_chats
            );
        }
        if let Err(error) = legacy::check_offline(&paths.host, true)
            .and_then(|()| gui::close(&paths.app).map(|_| ()))
        {
            host.resume()?;
            return Err(error);
        }
    } else {
        legacy::check_offline(&paths.host, true)?;
        gui::close(&paths.app)?;
    }
    service.unload()?;
    if let Some(id) = paths.link("current")? {
        crate::run(
            Command::new(paths.release(&id).join("agent-chat-host"))
                .arg("--stop-workers")
                .arg("--state-dir")
                .arg(&paths.host),
        )?;
    }
    Ok(())
}
