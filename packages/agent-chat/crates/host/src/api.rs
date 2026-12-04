use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener},
    path::PathBuf,
    sync::Arc,
};

use agent_chat_protocol::{
    ChatCommand, ChatId, ChatSummary, CommandReceipt, CreateChat, CreateScratch, HostInfo,
    PairRequest, PairResponse, ProjectInfo, ProviderInfo, WorkspaceMode,
};
use axum::{
    Extension, Json, Router,
    extract::{DefaultBodyLimit, Path, Query, Request, State},
    middleware::{self, Next},
    response::Response,
    routing::{get, post},
};
use axum_server::tls_rustls::RustlsConfig;
use serde::Deserialize;
use tokio::sync::Mutex;

#[cfg(not(any(target_os = "macos", windows)))]
use crate::sessions::Sessions;
#[cfg(any(target_os = "macos", windows))]
use crate::workers::Workers as Sessions;
use crate::{
    error::HostError,
    identity::{Pairing, PairingInfo, private_json},
    store::{Store, digest, random_id},
    workspace,
};
mod files;
mod history;
mod mail;

type Api<T> = Result<Json<T>, HostError>;

pub(crate) struct Host {
    pub(crate) fingerprint: String,
    pub(crate) store: Arc<Store>,
    pub(crate) sessions: Arc<Sessions>,
    pub(crate) local_token_hash: String,
    pub(crate) name: String,
    pub(crate) state_dir: PathBuf,
    pub(crate) primary: SocketAddr,
    pub(crate) sharing: Mutex<Option<u16>>,
    pub(crate) tls: RustlsConfig,
    pub(crate) pairing: Mutex<Pairing>,
    /// Serializes external provisioning for two simultaneous retries of a creation ID.
    pub(crate) creating: Mutex<()>,
}

pub(crate) fn router(host: Arc<Host>) -> Router {
    let private = Router::new()
        .merge(mail::desktop())
        .route("/v1/hosts/current", get(current))
        .route("/v1/usage/{provider}", get(usage))
        .route("/v1/attention", get(attention))
        .route("/v1/projects", post(add_project))
        .route("/v1/pairing", post(pairing))
        .route("/v1/sharing", post(sharing))
        .route("/v1/chats", get(chats).post(create))
        .route("/v1/scratch-chats", post(create_scratch))
        .route("/v1/history", get(history::search))
        .route(
            "/v1/chats/{id}",
            get(history::get_chat)
                .patch(history::edit)
                .delete(history::delete),
        )
        .route(
            "/v1/chats/{id}/draft",
            get(history::draft).put(history::save_draft),
        )
        .route(
            "/v1/chats/{id}/read",
            axum::routing::put(history::mark_read),
        )
        .route("/v1/chats/{id}/prepare", post(history::prepare))
        .route("/v1/chats/{id}/recovery", post(history::recover))
        .route("/v1/chats/{id}/files", get(files::list))
        .route("/v1/chats/{id}/fork", post(history::fork))
        .route(
            "/v1/chats/{id}/attachments",
            post(history::upload).layer(DefaultBodyLimit::max(
                agent_chat_protocol::MAX_ATTACHMENT_BYTES,
            )),
        )
        .route(
            "/v1/chats/{id}/attachments/{attachment}",
            get(history::download),
        )
        .route("/v1/chats/{id}/events", get(events))
        .route("/v1/chats/{id}/commands", post(command));
    #[cfg(any(target_os = "macos", windows))]
    let private = private
        .route("/v1/runtime", get(runtime))
        .route("/v1/runtime/drain", post(drain))
        .route("/v1/runtime/resume", post(resume_runtime))
        .route("/v1/chats/{id}/worker", get(worker))
        .route("/v1/chats/{id}/worker/upgrade", post(upgrade))
        .route_layer(middleware::from_fn_with_state(host.clone(), admit));
    let private = private.route_layer(middleware::from_fn_with_state(
        Arc::clone(&host),
        authenticate,
    ));
    let pair_route = post(pair);
    #[cfg(any(target_os = "macos", windows))]
    let pair_route = pair_route.route_layer(middleware::from_fn_with_state(host.clone(), admit));
    private
        .merge(mail::capabilities(&host))
        .route("/v1/pair", pair_route)
        .layer(DefaultBodyLimit::max(1024 * 1024))
        .with_state(host)
}

#[cfg(any(target_os = "macos", windows))]
async fn admit(
    State(host): State<Arc<Host>>,
    req: Request,
    next: Next,
) -> Result<Response, HostError> {
    if req.method() == axum::http::Method::GET
        || matches!(req.uri().path(), "/v1/runtime/drain" | "/v1/runtime/resume")
    {
        return Ok(next.run(req).await);
    }
    let guard = host.sessions.drained.clone().read_owned().await;
    if *guard {
        return Err(HostError::unavailable(
            "Coordinator is restarting. Reconnect before submitting changes.",
        ));
    }
    // The admitted mutation owns its lease even if the HTTP caller disconnects.
    Ok(tokio::spawn(async move {
        let _guard = guard;
        next.run(req).await
    })
    .await
    .map_err(anyhow::Error::from)?)
}
#[cfg(any(target_os = "macos", windows))]
async fn runtime(
    State(host): State<Arc<Host>>,
    Extension(client): Extension<Client>,
) -> Api<crate::workers::Runtime> {
    require_desktop(client)?;
    Ok(Json(host.sessions.runtime().await?))
}
#[cfg(any(target_os = "macos", windows))]
async fn drain(
    State(host): State<Arc<Host>>,
    Extension(client): Extension<Client>,
) -> Api<crate::workers::Runtime> {
    require_desktop(client)?;
    *host.sessions.drained.write().await = true;
    Ok(Json(host.sessions.runtime().await?))
}
#[cfg(any(target_os = "macos", windows))]
async fn resume_runtime(
    State(host): State<Arc<Host>>,
    Extension(client): Extension<Client>,
) -> Api<crate::workers::Runtime> {
    require_desktop(client)?;
    *host.sessions.drained.write().await = false;
    Ok(Json(host.sessions.runtime().await?))
}
#[cfg(any(target_os = "macos", windows))]
async fn worker(
    State(host): State<Arc<Host>>,
    Path(id): Path<String>,
) -> Api<agent_chat_protocol::WorkerStatus> {
    Ok(Json(host.sessions.status(&ChatId(id)).await?))
}
#[cfg(any(target_os = "macos", windows))]
async fn upgrade(
    State(host): State<Arc<Host>>,
    Path(id): Path<String>,
    Json(request): Json<agent_chat_protocol::UpgradeWorker>,
) -> Api<agent_chat_protocol::WorkerStatus> {
    Ok(Json(host.sessions.upgrade(&ChatId(id), &request).await?))
}

#[derive(Clone)]
struct Client {
    desktop: bool,
    identity: String,
}

async fn authenticate(
    State(host): State<Arc<Host>>,
    mut request: Request,
    next: Next,
) -> Result<Response, HostError> {
    let token = request
        .headers()
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .filter(|s| s.len() <= 256 && !s.is_empty())
        .ok_or_else(HostError::unauthorized)?;
    let token_digest = digest(token);
    let desktop = token_digest == host.local_token_hash;
    if !desktop && !host.store.authorized(token)? {
        return Err(HostError::unauthorized());
    }
    let identity = if desktop {
        "desktop".to_owned()
    } else {
        token_digest
    };
    request
        .extensions_mut()
        .insert(Client { desktop, identity });
    Ok(next.run(request).await)
}

fn require_desktop(client: Client) -> Result<(), HostError> {
    if client.desktop {
        Ok(())
    } else {
        Err(HostError::unauthorized())
    }
}

async fn pair(
    State(host): State<Arc<Host>>,
    Json(request): Json<PairRequest>,
) -> Api<PairResponse> {
    if request.device_name.trim().is_empty() || request.device_name.len() > 200 {
        return Err(HostError::invalid("provide a short device name"));
    }
    if !host.pairing.lock().await.consume(&request.code)? {
        return Err(HostError::unauthorized());
    }
    let token = format!("{}{}", random_id(), random_id());
    host.store.register_token(&token, &request.device_name)?;
    Ok(Json(PairResponse { token }))
}

async fn attention(State(host): State<Arc<Host>>) -> Api<Vec<agent_chat_protocol::ChatAttention>> {
    let mut rows = host.store.attention()?;
    let providers = host.sessions.registry.list();
    for row in &mut rows {
        if let Some(p) = providers.iter().find(|p| p.id == row.chat.provider_id) {
            row.agent.clone_from(&p.name);
        }
    }
    Ok(Json(rows))
}

async fn current(State(host): State<Arc<Host>>) -> Api<HostInfo> {
    let mut providers = Vec::new();
    for p in host.sessions.registry.list() {
        let (models, modes) = host.store.options(&p.id)?;
        providers.push(ProviderInfo {
            id: p.id.clone(),
            name: p.name.clone(),
            available: p.available,
            models,
            modes,
        });
    }
    Ok(Json(HostInfo {
        name: host.name.clone(),
        projects: host.store.projects()?,
        providers,
        scratch_chats: true,
    }))
}

#[derive(Default, Deserialize)]
struct UsageQuery {
    #[serde(default)]
    refresh: bool,
}
async fn usage(
    State(host): State<Arc<Host>>,
    Path(provider): Path<String>,
    Query(query): Query<UsageQuery>,
) -> Api<agent_chat_protocol::ProviderUsage> {
    host.sessions
        .registry
        .usage(&provider, query.refresh)
        .await
        .map(Json)
        .ok_or_else(|| HostError::not_found("Provider does not exist on this host"))
}

#[derive(Deserialize)]
struct NewProject {
    path: PathBuf,
}
async fn add_project(
    State(host): State<Arc<Host>>,
    Extension(client): Extension<Client>,
    Json(project): Json<NewProject>,
) -> Api<ProjectInfo> {
    require_desktop(client)?;
    if !project.path.is_absolute() {
        return Err(HostError::invalid("select an absolute path on this host"));
    }
    let path =
        workspace::project_root(&project.path).map_err(|e| HostError::invalid(e.to_string()))?;
    Ok(Json(host.store.register_project(&path)?))
}

async fn pairing(
    State(host): State<Arc<Host>>,
    Extension(client): Extension<Client>,
) -> Api<PairingInfo> {
    require_desktop(client)?;
    let port = host.sharing.lock().await.unwrap_or(host.primary.port());
    Ok(Json(host.pairing.lock().await.issue(port)?))
}

/// Called only from the local desktop after its user opts in to remote pairing.
async fn sharing(
    State(host): State<Arc<Host>>,
    Extension(client): Extension<Client>,
) -> Api<PairingInfo> {
    require_desktop(client)?;
    let port = share_listener(&host).await?;
    Ok(Json(host.pairing.lock().await.issue(port)?))
}

async fn share_listener(host: &Arc<Host>) -> Result<u16, HostError> {
    let mut active = host.sharing.lock().await;
    let port = if let Some(port) = *active {
        port
    } else if !host.primary.ip().is_loopback() {
        host.primary.port()
    } else {
        let server = TcpListener::bind((Ipv4Addr::UNSPECIFIED, 0)).map_err(anyhow::Error::from)?;
        let port = server.local_addr().map_err(anyhow::Error::from)?.port();
        private_json(&host.state_dir.join("sharing.json"), &port)?;
        spawn_listener(server, Arc::clone(host))?;
        port
    };
    *active = Some(port);
    Ok(port)
}

pub(crate) fn spawn_listener(listener: TcpListener, host: Arc<Host>) -> Result<(), HostError> {
    let server =
        axum_server::from_tcp_rustls(listener, host.tls.clone()).map_err(anyhow::Error::from)?;
    tokio::spawn(async move {
        if let Err(error) = server.serve(router(host).into_make_service()).await {
            eprintln!("Sharing listener stopped: {error}");
        }
    });
    Ok(())
}

pub(crate) fn discovery_ip(addr: SocketAddr) -> IpAddr {
    match addr.ip() {
        IpAddr::V4(ip) if ip.is_unspecified() => IpAddr::V4(Ipv4Addr::LOCALHOST),
        IpAddr::V6(ip) if ip.is_unspecified() => IpAddr::V6(std::net::Ipv6Addr::LOCALHOST),
        ip => ip,
    }
}

async fn chats(State(host): State<Arc<Host>>) -> Api<Vec<ChatSummary>> {
    Ok(Json(host.store.chats()?))
}

async fn create(
    State(host): State<Arc<Host>>,
    Json(request): Json<CreateChat>,
) -> Api<ChatSummary> {
    if request
        .project_id
        .starts_with(workspace::SCRATCH_PROJECT_PREFIX)
    {
        return Err(HostError::invalid("select a registered project"));
    }
    create_workspace(host, request, None).await
}

async fn create_scratch(
    State(host): State<Arc<Host>>,
    Json(request): Json<CreateScratch>,
) -> Api<ChatSummary> {
    let mut root = host.state_dir.as_os_str().to_owned();
    root.push(".scratch");
    let root = PathBuf::from(root);
    let key = digest(&request.command_id.0);
    let folder = root.join(&key);
    let request = CreateChat {
        command_id: request.command_id,
        project_id: format!("{}{key}", workspace::SCRATCH_PROJECT_PREFIX),
        provider_id: request.provider_id,
        title: request.title,
        workspace: WorkspaceMode::Existing,
        model: None,
        mode: None,
    };
    create_workspace(host, request, Some((root, folder))).await
}

async fn create_workspace(
    host: Arc<Host>,
    request: CreateChat,
    scratch: Option<(PathBuf, PathBuf)>,
) -> Api<ChatSummary> {
    if request.command_id.0.is_empty()
        || request.command_id.0.len() > 128
        || request.title.trim().is_empty()
        || request.title.len() > 500
    {
        return Err(HostError::invalid(
            "provide a command ID and a short chat title",
        ));
    }
    let available = host
        .sessions
        .registry
        .list()
        .iter()
        .any(|p| p.id == request.provider_id && p.available);
    // The async task owns the provisioning lock even when the HTTP request goes away.
    let chat = tokio::spawn(async move {
        let _guard = host.creating.lock().await;
        let (id, ready, project) = match &scratch {
            Some((_, folder)) => {
                let (id, ready) =
                    host.store
                        .reserve_workspace(&request, available, Some(folder))?;
                (id, ready, folder.clone())
            }
            None => {
                let project = host.store.project_path(&request.project_id)?;
                let (id, ready) = host.store.reserve_chat(&request, available)?;
                (id, ready, project)
            }
        };
        if !ready {
            let dir = host.state_dir.join("worktrees").join(&id.0);
            let mode = request.workspace;
            let directory = tokio::task::spawn_blocking(move || match scratch {
                Some((root, folder)) => workspace::prepare_scratch(&root, &folder),
                None => workspace::provision(&project, &dir, &mode),
            })
            .await
            .map_err(anyhow::Error::from)?
            .map_err(|e| HostError::invalid(e.to_string()))?;
            host.store.finish_chat(&id, &directory)?;
        }
        host.store.chat(&id)
    })
    .await
    .map_err(anyhow::Error::from)??;
    Ok(Json(chat))
}

#[derive(Deserialize, Default)]
struct Cursor {
    usage_revision: Option<u64>,
    #[serde(default)]
    after: u64,
    #[serde(default)]
    wait_ms: u64,
}

async fn events(
    State(host): State<Arc<Host>>,
    Path(id): Path<String>,
    Query(cursor): Query<Cursor>,
) -> Result<impl axum::response::IntoResponse, HostError> {
    if i64::try_from(cursor.after).is_err() {
        return Err(HostError::invalid("invalid replay cursor"));
    }
    let chat = ChatId(id);
    let mut changed = host.store.subscribe();
    let deadline =
        tokio::time::Instant::now() + std::time::Duration::from_millis(cursor.wait_ms.min(30_000));
    loop {
        let events = host.store.events(&chat, cursor.after)?;
        let revision = match cursor.usage_revision {
            Some(_) => host.store.usage_revision(&chat)?,
            None => 0,
        };
        if !events.is_empty()
            || cursor.usage_revision.is_some_and(|old| old != revision)
            || tokio::time::Instant::now() >= deadline
        {
            return Ok((
                [(
                    agent_chat_protocol::USAGE_REVISION_HEADER,
                    revision.to_string(),
                )],
                Json(events),
            ));
        }
        // A worker's post-commit wakeup may be lost during daemon replacement.
        // Recheck the indexed cursor even when no notification arrives.
        #[cfg(any(target_os = "macos", windows))]
        let wake = deadline.min(tokio::time::Instant::now() + std::time::Duration::from_secs(1));
        #[cfg(not(any(target_os = "macos", windows)))]
        let wake = deadline;
        let _ = tokio::time::timeout_at(wake, changed.changed()).await;
    }
}

async fn command(
    State(host): State<Arc<Host>>,
    Path(id): Path<String>,
    Json(command): Json<ChatCommand>,
) -> Api<CommandReceipt> {
    if command.id.0.is_empty() || command.id.0.len() > 128 {
        return Err(HostError::invalid("provide a command ID"));
    }
    if command.id.0.starts_with(crate::store::mail::STEER)
        || command.id.0.starts_with(crate::store::mail::BATCH)
    {
        return Err(HostError::invalid("reserved command identity"));
    }
    let receipt = tokio::spawn(async move { host.sessions.dispatch(ChatId(id), command).await })
        .await
        .map_err(anyhow::Error::from)??;
    Ok(Json(receipt))
}
