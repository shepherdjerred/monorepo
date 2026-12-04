use super::{Api, Client, Host, require_desktop};
use crate::{
    error::HostError,
    messaging::{self as net, Challenge, Enrolled, Enrollment, Envelope},
    store::random_id,
};
use agent_chat_protocol::{
    AgentChatInfo, AgentMessage, AgentSend, LinkInvite, LinkPeer, LinkedHost, MessageStatus,
};
use axum::{
    Extension, Json, Router,
    extract::{Path, Query, State},
    http::HeaderMap,
    routing::{delete, get, post},
};
use reqwest::Method;
use serde::Deserialize;
use std::sync::Arc;

pub(super) fn desktop() -> Router<Arc<Host>> {
    Router::new()
        .route("/v1/messaging/listen", post(listen))
        .route("/v1/messaging/invites", post(invite))
        .route("/v1/messaging/peers", get(peers).post(link))
        .route("/v1/messaging/peers/{id}", delete(unlink))
}
pub(super) fn capabilities(_host: &Arc<Host>) -> Router<Arc<Host>> {
    let routes = Router::new()
        .route("/v1/agent/chats", get(directory))
        .route("/v1/agent/inbox", get(inbox))
        .route("/v1/agent/outbox", get(outbox))
        .route("/v1/agent/messages/{id}", get(message))
        .route("/v1/agent/send", post(send))
        .route("/v1/messaging/enroll", post(enroll))
        .route("/v1/messaging/prove", post(prove))
        .route("/v1/messaging/directory", get(peer_directory))
        .route("/v1/messaging/deliver", post(deliver))
        .route("/v1/messaging/receipts/{id}", get(receipt))
        .route("/v1/messaging/unlink", delete(peer_unlink));
    #[cfg(any(target_os = "macos", windows))]
    let routes = routes.route_layer(axum::middleware::from_fn_with_state(
        _host.clone(),
        super::admit,
    ));
    routes
}
fn local_id(host: &Host) -> String {
    net::host_id(&host.fingerprint)
}
fn bearer(headers: &HeaderMap) -> Result<&str, HostError> {
    headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .filter(|s| !s.is_empty() && s.len() < 256)
        .ok_or_else(HostError::unauthorized)
}
fn caller(host: &Host, h: &HeaderMap) -> Result<String, HostError> {
    Ok(format!(
        "{}/{}",
        local_id(host),
        host.store.agent_identity(bearer(h)?)?
    ))
}
fn linked(host: &Host, url: String) -> LinkedHost {
    LinkedHost {
        id: local_id(host),
        name: host.name.clone(),
        url,
        certificate_sha256: host.fingerprint.clone(),
    }
}
async fn invite(
    State(host): State<Arc<Host>>,
    Extension(client): Extension<Client>,
) -> Api<LinkInvite> {
    require_desktop(client)?;
    let code = random_id();
    host.store.invite(&code)?;
    let port = super::share_listener(&host).await?;
    Ok(Json(LinkInvite {
        host_id: local_id(&host),
        name: host.name.clone(),
        certificate_sha256: host.fingerprint.clone(),
        code,
        port,
    }))
}
async fn listen(
    State(host): State<Arc<Host>>,
    Extension(client): Extension<Client>,
) -> Api<serde_json::Value> {
    require_desktop(client)?;
    Ok(Json(
        serde_json::json!({"port":super::share_listener(&host).await?}),
    ))
}
async fn peers(
    State(host): State<Arc<Host>>,
    Extension(client): Extension<Client>,
) -> Api<Vec<LinkedHost>> {
    require_desktop(client)?;
    Ok(Json(
        host.store.peers()?.into_iter().map(|p| p.info).collect(),
    ))
}
async fn link(
    State(host): State<Arc<Host>>,
    Extension(client): Extension<Client>,
    Json(r): Json<LinkPeer>,
) -> Api<LinkedHost> {
    require_desktop(client)?;
    let pin = net::normalize_pin(&r.certificate_sha256)?;
    let remote = net::host_id(&pin);
    if remote == local_id(&host) {
        return Err(HostError::invalid("cannot link this host to itself"));
    }
    let url = net::origin(&r.url)?;
    let own = linked(&host, net::origin(&r.return_url)?);
    if r.code.len() > 256 || r.code.is_empty() {
        return Err(HostError::invalid("invalid invitation code"));
    }
    let request = crate::store::digest(
        serde_json::to_vec(&(&url, &r.code, &own)).map_err(anyhow::Error::from)?,
    );
    let inbound = host.store.pending_link(&remote, &request)?;
    let response = net::http(&pin)?
        .post(format!("{url}/v1/messaging/enroll"))
        .json(&Enrollment {
            host: own,
            code: r.code,
            inbound: inbound.clone(),
        })
        .send()
        .await
        .map_err(net::offline)?;
    let mut peer: Enrolled = net::decode(response).await?;
    if peer.host.id != remote || peer.host.certificate_sha256 != pin || peer.inbound.len() != 72 {
        return Err(HostError::conflict("invited host identity mismatch"));
    }
    peer.host.url = url;
    host.store
        .complete_link(&peer.host, &inbound, &peer.inbound)?;
    Ok(Json(peer.host))
}
async fn enroll(State(host): State<Arc<Host>>, Json(mut e): Json<Enrollment>) -> Api<Enrolled> {
    if e.host.name.len() > 255 || e.inbound.len() != 72 || e.code.len() > 256 || e.code.is_empty() {
        return Err(HostError::unauthorized());
    }
    let pin = net::normalize_pin(&e.host.certificate_sha256)?;
    if e.host.id != net::host_id(&pin) || e.host.id == local_id(&host) {
        return Err(HostError::unauthorized());
    }
    e.host.url = net::origin(&e.host.url)?;
    // Verify a live invitation before making any outbound connection. Prove
    // the other side controls its claimed TLS leaf and possesses its capability.
    e.host.certificate_sha256.clone_from(&pin);
    host.store.check_invite(&e.code, &e.host, &e.inbound)?;
    let nonce = random_id();
    let proof = net::http(&pin)?
        .post(format!("{}/v1/messaging/prove", e.host.url))
        .bearer_auth(&e.inbound)
        .json(&Challenge {
            host_id: local_id(&host),
            nonce: nonce.clone(),
        })
        .send()
        .await
        .map_err(net::offline)?;
    if net::decode::<String>(proof).await? != nonce {
        return Err(HostError::unauthorized());
    }
    let inbound = host.store.enroll(&e.code, &e.host, &e.inbound)?;
    Ok(Json(Enrolled {
        host: linked(&host, String::new()),
        inbound,
    }))
}
async fn prove(
    State(host): State<Arc<Host>>,
    headers: HeaderMap,
    Json(c): Json<Challenge>,
) -> Api<String> {
    host.store.prove(&c.host_id, bearer(&headers)?)?;
    if c.nonce.len() > 128 {
        return Err(HostError::invalid("invalid nonce"));
    }
    Ok(Json(c.nonce))
}
async fn unlink(
    State(host): State<Arc<Host>>,
    Extension(client): Extension<Client>,
    Path(id): Path<String>,
) -> Api<()> {
    require_desktop(client)?;
    let peer = host.store.peer(&id)?;
    host.store.unlink(&id)?;
    net::revoke(&host, &peer).await?;
    Ok(Json(()))
}
async fn peer_unlink(State(host): State<Arc<Host>>, headers: HeaderMap) -> Api<()> {
    host.store.peer_unlink(bearer(&headers)?)?;
    Ok(Json(()))
}
async fn directory(State(host): State<Arc<Host>>, headers: HeaderMap) -> Api<Vec<AgentChatInfo>> {
    caller(&host, &headers)?;
    let mut result = host.store.agent_directory(&local_id(&host))?;
    let mut requests = tokio::task::JoinSet::new();
    for peer in host.store.peers()? {
        requests.spawn(async move {
            let response = net::request(&peer, Method::GET, "/v1/messaging/directory")?
                .timeout(std::time::Duration::from_secs(3))
                .send()
                .await
                .map_err(net::offline)?;
            let items: Vec<AgentChatInfo> = net::decode(response).await?;
            Ok::<_, HostError>(
                items
                    .into_iter()
                    .filter(|c| net::address(&c.address).is_ok_and(|(id, _)| id == peer.info.id))
                    .collect::<Vec<_>>(),
            )
        });
    }
    while let Some(item) = requests.join_next().await {
        if let Ok(Ok(mut rows)) = item {
            result.append(&mut rows);
        }
    }
    result.sort_by(|a, b| a.address.cmp(&b.address));
    Ok(Json(result))
}
async fn peer_directory(
    State(host): State<Arc<Host>>,
    headers: HeaderMap,
) -> Api<Vec<AgentChatInfo>> {
    host.store.peer_identity(bearer(&headers)?)?;
    Ok(Json(host.store.agent_directory(&local_id(&host))?))
}
#[derive(Default, Deserialize)]
struct Cursor {
    #[serde(default)]
    after: u64,
}
async fn inbox(
    State(host): State<Arc<Host>>,
    headers: HeaderMap,
    Query(q): Query<Cursor>,
) -> Api<Vec<AgentMessage>> {
    Ok(Json(host.store.list_mail(
        &caller(&host, &headers)?,
        true,
        q.after,
    )?))
}
async fn outbox(
    State(host): State<Arc<Host>>,
    headers: HeaderMap,
    Query(q): Query<Cursor>,
) -> Api<Vec<AgentMessage>> {
    Ok(Json(host.store.list_mail(
        &caller(&host, &headers)?,
        false,
        q.after,
    )?))
}
async fn message(
    State(host): State<Arc<Host>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Api<AgentMessage> {
    let who = caller(&host, &headers)?;
    let m = host.store.message(&id)?.message;
    if m.from != who && m.to != who {
        return Err(HostError::not_found("unknown message"));
    }
    Ok(Json(m))
}
async fn send(
    State(host): State<Arc<Host>>,
    headers: HeaderMap,
    Json(s): Json<AgentSend>,
) -> Api<AgentMessage> {
    let who = caller(&host, &headers)?;
    tokio::spawn(submit(host, who, s))
        .await
        .map_err(anyhow::Error::from)?
}
async fn submit(host: Arc<Host>, who: String, s: AgentSend) -> Api<AgentMessage> {
    net::validate(&s)?;
    let (dest, _) = net::address(&s.to)?;
    let peer = if dest == local_id(&host) {
        None
    } else {
        Some(host.store.peer(dest)?)
    };
    let (stored, fresh) = host.store.reserve_message(&who, &s, None)?;
    if !fresh && (peer.is_some() || s.steer || stored.message.status != MessageStatus::Outbox) {
        return Ok(Json(stored.message));
    }
    let Some(peer) = peer else {
        return Ok(Json(net::local(&host, stored).await?));
    };
    if !s.steer {
        return Ok(Json(stored.message));
    }
    host.store
        .update_mail(&stored.message.id, MessageStatus::Dispatching, None)?;
    let m = match net::transmit(&host, &peer, &stored, true).await {
        Ok(m) => m,
        Err(err) => host.store.update_mail(
            &stored.message.id,
            MessageStatus::Unconfirmed,
            Some(&err.to_string()),
        )?,
    };
    Ok(Json(m))
}
async fn deliver(
    State(host): State<Arc<Host>>,
    headers: HeaderMap,
    Json(e): Json<Envelope>,
) -> Api<AgentMessage> {
    let peer = host.store.peer_identity(bearer(&headers)?)?;
    let (source, _) = net::address(&e.from)?;
    net::validate(&e.request)?;
    let (dest, _) = net::address(&e.request.to)?;
    if source != peer || dest != local_id(&host) || uuid::Uuid::parse_str(&e.id).is_err() {
        return Err(HostError::unauthorized());
    }
    tokio::spawn(async move {
        let (stored, _) = host
            .store
            .reserve_message(&e.from, &e.request, Some(&e.id))?;
        Ok(Json(net::local(&host, stored).await?))
    })
    .await
    .map_err(anyhow::Error::from)?
}
async fn receipt(
    State(host): State<Arc<Host>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Api<AgentMessage> {
    let peer = host.store.peer_identity(bearer(&headers)?)?;
    let m = host.store.message(&id)?.message;
    if net::address(&m.from)?.0 != peer || net::address(&m.to)?.0 != local_id(&host) {
        return Err(HostError::not_found("unknown message"));
    }
    Ok(Json(m))
}
