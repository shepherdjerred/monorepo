use super::reports::respond;
use super::{AdminState, deleted};
use crate::tls::{INTERCEPTED_HOSTS, is_intercepted_host, strip_port};
use crate::types::GatewayError;
use axum::Json;
use axum::extract::{Path, State};
use axum::response::Response;
use serde::Deserialize;
use std::sync::Arc;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct SetPassthrough {
    host: String,
    reason: String,
}

fn intercepted(host: &str) -> Result<String, GatewayError> {
    if is_intercepted_host(host) {
        return Ok(strip_port(host).to_ascii_lowercase());
    }
    Err(GatewayError::BadRequest(format!(
        "{host} is never decrypted; choose one of {}",
        INTERCEPTED_HOSTS.join(", ")
    )))
}

pub(super) async fn list(State(state): State<Arc<AdminState>>) -> Response {
    respond(state.ledger.list_passthroughs().await)
}

pub(super) async fn set(
    State(state): State<Arc<AdminState>>,
    Json(request): Json<SetPassthrough>,
) -> Response {
    let change = async {
        let host = intercepted(&request.host)?;
        let reason = request.reason.trim();
        if reason.is_empty() {
            return Err(GatewayError::BadRequest("reason is required".to_owned()));
        }
        state.ledger.set_passthrough(host, reason.to_owned()).await
    };
    respond(change.await)
}

pub(super) async fn delete(
    State(state): State<Arc<AdminState>>,
    Path(host): Path<String>,
) -> Response {
    let host = host.to_ascii_lowercase();
    deleted(&host, state.ledger.delete_passthrough(&host).await)
}
