use super::*;
use crate::store::HistoryFilters;
use agent_chat_protocol::{AttachmentRef, ChatPatch, Draft, ForkChat, HistoryEntry};
use axum::{
    body::Bytes,
    http::{StatusCode, header},
    response::IntoResponse,
};

pub(super) async fn get_chat(
    State(host): State<Arc<Host>>,
    Path(id): Path<String>,
) -> Api<ChatSummary> {
    Ok(Json(host.store.chat(&ChatId(id))?))
}
pub(super) async fn search(
    State(host): State<Arc<Host>>,
    Extension(client): Extension<Client>,
    Query(filters): Query<HistoryFilters>,
) -> Api<Vec<HistoryEntry>> {
    let result =
        tokio::task::spawn_blocking(move || host.store.history(&client.identity, &filters))
            .await
            .map_err(anyhow::Error::from)??;
    Ok(Json(result))
}

pub(super) async fn edit(
    State(host): State<Arc<Host>>,
    Path(id): Path<String>,
    Json(patch): Json<ChatPatch>,
) -> Api<ChatSummary> {
    Ok(Json(host.store.edit_chat(&ChatId(id), &patch)?))
}

pub(super) async fn delete(
    State(host): State<Arc<Host>>,
    Path(id): Path<String>,
) -> Result<StatusCode, HostError> {
    host.sessions.delete(&ChatId(id)).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn draft(State(host): State<Arc<Host>>, Path(id): Path<String>) -> Api<Draft> {
    Ok(Json(host.store.draft(&ChatId(id))?))
}

pub(super) async fn save_draft(
    State(host): State<Arc<Host>>,
    Path(id): Path<String>,
    Json(draft): Json<Draft>,
) -> Api<Draft> {
    host.store.set_draft(&ChatId(id), &draft)?;
    Ok(Json(draft))
}

#[derive(Deserialize)]
pub(super) struct Position {
    sequence: u64,
}

pub(super) async fn mark_read(
    State(host): State<Arc<Host>>,
    Extension(client): Extension<Client>,
    Path(id): Path<String>,
    Json(position): Json<Position>,
) -> Result<StatusCode, HostError> {
    host.store
        .mark_read(&ChatId(id), &client.identity, position.sequence)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub(super) struct Upload {
    name: String,
    mime: String,
}

pub(super) async fn upload(
    State(host): State<Arc<Host>>,
    Path(id): Path<String>,
    Query(upload): Query<Upload>,
    body: Bytes,
) -> Api<AttachmentRef> {
    let store = Arc::clone(&host.store);
    let attachment = tokio::task::spawn_blocking(move || {
        store.upload(&ChatId(id), &upload.name, &upload.mime, &body)
    })
    .await
    .map_err(anyhow::Error::from)??;
    Ok(Json(attachment))
}

pub(super) async fn download(
    State(host): State<Arc<Host>>,
    Path((id, attachment)): Path<(String, String)>,
) -> Result<Response, HostError> {
    let store = Arc::clone(&host.store);
    let (meta, bytes) =
        tokio::task::spawn_blocking(move || store.attachment(&ChatId(id), &attachment))
            .await
            .map_err(anyhow::Error::from)??;
    Ok((
        [
            (header::CONTENT_TYPE, meta.mime.as_str()),
            (header::CONTENT_DISPOSITION, "attachment"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        bytes,
    )
        .into_response())
}

pub(super) async fn prepare(
    State(host): State<Arc<Host>>,
    Path(id): Path<String>,
) -> Result<StatusCode, HostError> {
    host.sessions.prepare(ChatId(id)).await?;
    Ok(StatusCode::ACCEPTED)
}

#[derive(Deserialize)]
pub(super) struct Acknowledgment {
    sequence: u64,
}

pub(super) async fn recover(
    State(host): State<Arc<Host>>,
    Path(id): Path<String>,
    Json(request): Json<Acknowledgment>,
) -> Result<StatusCode, HostError> {
    let chat = ChatId(id);
    host.store.acknowledge_recovery(&chat, request.sequence)?;
    if host.store.has_queue(&chat)? {
        host.sessions.prepare(chat).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn fork(
    State(host): State<Arc<Host>>,
    Path(id): Path<String>,
    Json(request): Json<ForkChat>,
) -> Api<ChatSummary> {
    let chat = tokio::spawn(async move {
        let _guard = host.creating.lock().await;
        host.sessions.fork(&ChatId(id), &request).await
    })
    .await
    .map_err(anyhow::Error::from)??;
    Ok(Json(chat))
}
