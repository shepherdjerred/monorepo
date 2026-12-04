#![cfg_attr(
    all(windows, feature = "windows-background"),
    windows_subsystem = "windows"
)]

mod api;
mod error;
mod identity;
mod messaging;
#[cfg(target_os = "macos")]
mod notifications;
#[cfg(windows)]
#[path = "notifications/windows.rs"]
mod notifications;
mod sessions;
mod store;
#[cfg(test)]
mod tests;
#[cfg(windows)]
mod windows_pipe;
#[cfg(any(target_os = "macos", windows))]
mod workers;
mod workspace;

use agent_chat_providers::{AcpProvider, Registry};
use anyhow::{Context, Result};
use clap::Parser;
use identity::{Discovery, Pairing, StateDir, private_json};
use std::{
    fs,
    net::{Ipv4Addr, SocketAddr, TcpListener},
    path::{Path, PathBuf},
    sync::Arc,
};
use store::{Store, digest, random_id};
use tokio::sync::Mutex;

#[derive(Parser)]
#[command(about = "Host Agent Chat projects and provider sessions on this computer")]
struct Args {
    /// Project folder to expose. Repeat to register several folders.
    #[arg(long, value_name = "DIRECTORY")]
    project: Vec<PathBuf>,
    /// Address to bind. A loopback address is private to this device.
    #[arg(long, default_value = "127.0.0.1:0")]
    listen: SocketAddr,
    /// Private state directory for the host's database, keys, and worktrees.
    #[arg(long)]
    state_dir: Option<PathBuf>,
    /// JSON array of additional ACP providers. Only read from the host at startup.
    #[arg(long)]
    providers: Option<PathBuf>,
    /// Immutable build to use for newly assigned per-chat desktop workers.
    #[cfg(any(target_os = "macos", windows))]
    #[arg(long)]
    worker_executable: Option<PathBuf>,
    #[cfg(any(target_os = "macos", windows))]
    #[arg(long, hide = true)]
    worker_chat: Option<String>,
    /// Print this build's runtime and persistent-schema compatibility.
    #[cfg(any(target_os = "macos", windows))]
    #[arg(long)]
    print_compatibility: bool,
    /// Unload the independent worker jobs of this state directory.
    #[cfg(any(target_os = "macos", windows))]
    #[arg(long, requires = "state_dir")]
    stop_workers: bool,
}

fn registry(config: Option<&Path>) -> Result<Registry> {
    configured_registry(Registry::discover(), config)
}

fn configured_registry(base: Registry, config: Option<&Path>) -> Result<Registry> {
    match config {
        Some(path) => {
            let providers: Vec<AcpProvider> =
                serde_json::from_slice(&fs::read(path).context("reading custom providers file")?)?;
            providers
                .into_iter()
                .try_fold(base, |registry, p| registry.with_acp(p))
        }
        None => Ok(base),
    }
}

fn main() -> Result<()> {
    let args = Args::parse();
    let mut runtime = tokio::runtime::Builder::new_multi_thread();
    // Each worker supervises just one provider. Avoid one full host-sized
    // thread pool per open conversation.
    #[cfg(any(target_os = "macos", windows))]
    if args.worker_chat.is_some() {
        runtime.worker_threads(2);
    }
    runtime.enable_all().build()?.block_on(run(args))
}

async fn run(args: Args) -> Result<()> {
    #[cfg(any(target_os = "macos", windows))]
    if args.print_compatibility {
        println!("{}", serde_json::to_string(&workers::compatibility()?)?);
        return Ok(());
    }
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_target(false)
        .init();
    // Other transports may feature-unify another crypto provider.
    // Select the linked implementation explicitly at the process entry point.
    let _ = rustls::crypto::ring::default_provider().install_default();
    let path = args
        .state_dir
        .or_else(|| dirs::data_local_dir().map(|p| p.join("agent-chat").join("host")))
        .context("no local application data directory; specify --state-dir")?;
    let providers = args.providers.map(fs::canonicalize).transpose()?;
    #[cfg(any(target_os = "macos", windows))]
    {
        if args.stop_workers {
            return workers::stop(&path).await;
        }
        if let Some(chat) = args.worker_chat {
            return workers::run(&path, agent_chat_protocol::ChatId(chat), providers).await;
        }
    }
    let dir = StateDir::acquire(&path)?;
    let database = Arc::new(Store::open(&dir.path.join("host.sqlite3"))?);
    let (fingerprint, tls) = identity::tls_identity(&dir.path).await?;
    #[cfg(any(target_os = "macos", windows))]
    let _notifications = database.listen_for_workers(&dir.path)?;
    if args.project.is_empty() {
        #[cfg(any(target_os = "macos", windows))]
        let unmanaged = args.worker_executable.is_none()
            && !std::env::current_exe()?
                .with_file_name(workers::worker_name())
                .is_file();
        #[cfg(not(any(target_os = "macos", windows)))]
        let unmanaged = true;
        if unmanaged && database.projects()?.is_empty() {
            database.register_project(&workspace::project_root(&std::env::current_dir()?)?)?;
        }
    } else {
        for project in args.project {
            database.register_project(&workspace::project_root(&project)?)?;
        }
    }
    let registry = registry(providers.as_deref())?;
    #[cfg(any(target_os = "macos", windows))]
    let sessions = {
        let workers = Arc::new(workers::Workers::new(
            &dir.path,
            database.clone(),
            registry,
            providers,
            args.worker_executable,
        )?);
        workers.restore().await?;
        workers
    };
    #[cfg(not(any(target_os = "macos", windows)))]
    let sessions = {
        database.recover()?;
        let sessions = Arc::new(sessions::Sessions::new(Arc::clone(&database), registry));
        sessions.restore_queues()?;
        sessions
    };
    let listener = TcpListener::bind(args.listen).context("binding host listener")?;
    let primary = listener.local_addr()?;
    let shared = match fs::read(dir.path.join("sharing.json")) {
        Ok(bytes) if primary.ip().is_loopback() => {
            let port: u16 = serde_json::from_slice(&bytes)?;
            Some(
                TcpListener::bind((Ipv4Addr::UNSPECIFIED, port))
                    .context("restoring the opted-in sharing address")?,
            )
        }
        Ok(_) => None,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.into()),
    };
    let sharing_port = shared
        .as_ref()
        .map(|l| l.local_addr().map(|a| a.port()))
        .transpose()?;
    let mut pairing = Pairing::new(&dir.path, fingerprint.clone());
    pairing.issue(sharing_port.unwrap_or(primary.port()))?;
    let local_token = format!("{}{}", random_id(), random_id());
    let host = Arc::new(api::Host {
        fingerprint: fingerprint.clone(),
        sessions,
        store: database,
        local_token_hash: digest(&local_token),
        name: hostname::get()?.to_string_lossy().into_owned(),
        primary,
        tls: tls.clone(),
        state_dir: dir.path.clone(),
        sharing: Mutex::new(sharing_port),
        pairing: Mutex::new(pairing),
        creating: Mutex::new(()),
    });
    if let Some(listener) = shared {
        api::spawn_listener(listener, Arc::clone(&host))?;
    }
    let url = format!(
        "https://{}",
        SocketAddr::new(api::discovery_ip(primary), primary.port())
    );
    let server = axum_server::from_tcp_rustls(listener, tls)?;
    messaging::start(&host, &url)?;
    private_json(
        &dir.path.join("connection.json"),
        &Discovery {
            url: url.clone(),
            certificate_sha256: &fingerprint,
            token: &local_token,
        },
    )?;
    eprintln!(
        "Agent Chat host listening at {url}. Device pairing details are in {}",
        dir.path.join("pairing.json").display()
    );
    server.serve(api::router(host).into_make_service()).await?;
    Ok(())
}
