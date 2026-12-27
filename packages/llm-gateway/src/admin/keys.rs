use super::{AdminState, deleted};
use crate::auth;
use crate::reverse_proxy::error_response;
use crate::types::admin::{KeyUsage, VirtualKeyPatch};
use crate::types::{CreateVirtualKeyInput, GatewayError, Provider, VirtualKeyRecord};
use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use chrono::{Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::Arc;
use uuid::Uuid;

const MAX_GRACE_SECONDS: u32 = 7 * 24 * 60 * 60;

/// Response returned when creating or rotating a virtual key (includes one-time plaintext secret).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateVirtualKeyResponse {
    pub key: VirtualKeyRecord,
    pub plaintext_key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KeyWithUsage {
    #[serde(flatten)]
    pub key: VirtualKeyRecord,
    #[serde(flatten)]
    pub usage: KeyUsage,
}

#[derive(Debug, Clone, Deserialize)]
pub(super) struct ToggleKeyRequest {
    enabled: Option<bool>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RotateKeyRequest {
    /// How long the old secret keeps working. It stops at once by default.
    #[serde(default)]
    grace_seconds: u32,
}

/// An empty body means the defaults.
fn optional_body<T: Default + serde::de::DeserializeOwned>(body: &[u8]) -> Result<T, GatewayError> {
    if body.is_empty() {
        return Ok(T::default());
    }
    serde_json::from_slice(body)
        .map_err(|err| GatewayError::BadRequest(format!("invalid payload: {err}")))
}

/// Refuse a setting that could only be a mistake: an unknown provider would deny every request.
fn check_key_settings(
    providers: Option<&[String]>,
    limits: [(&str, Option<i32>); 2],
) -> Result<(), GatewayError> {
    for name in providers.unwrap_or_default() {
        let known = name == "*"
            || Provider::parse(name).is_ok_and(|p| name.eq_ignore_ascii_case(p.as_str()));
        if !known {
            return Err(GatewayError::BadRequest(format!(
                "allowed_providers names an unknown provider: {name}"
            )));
        }
    }
    for (name, limit) in limits {
        if limit.is_some_and(|limit| limit < 0) {
            return Err(GatewayError::BadRequest(format!("{name} must be >= 0")));
        }
    }
    Ok(())
}

pub(super) async fn list_keys(State(state): State<Arc<AdminState>>) -> Response {
    let read = async || {
        let keys = state.store.list_virtual_keys().await?;
        let usage = state.report_ledger.key_usage(Utc::now()).await?;
        Ok::<_, GatewayError>((keys, usage))
    };
    match read().await {
        Ok((keys, usage)) => {
            let keys: Vec<KeyWithUsage> = keys
                .into_iter()
                .map(|key| KeyWithUsage {
                    usage: usage.get(&key.id).copied().unwrap_or_default(),
                    key,
                })
                .collect();
            (StatusCode::OK, Json(keys)).into_response()
        }
        Err(err) => error_response(&err),
    }
}

pub(super) async fn create_key(
    State(state): State<Arc<AdminState>>,
    Json(input): Json<CreateVirtualKeyInput>,
) -> Response {
    if input.name.trim().is_empty() {
        return error_response(&GatewayError::BadRequest(
            "virtual key name must not be empty".to_owned(),
        ));
    }
    let limits = [
        ("rpm_limit", input.rpm_limit),
        ("tpm_limit", input.tpm_limit),
    ];
    if let Err(err) = check_key_settings(Some(&input.allowed_providers), limits) {
        return error_response(&err);
    }
    let (plaintext_key, key_prefix, key_hash) = auth::generate_virtual_key();
    match state
        .store
        .create_virtual_key(input, key_prefix, key_hash)
        .await
    {
        Ok(key) => (
            StatusCode::CREATED,
            Json(CreateVirtualKeyResponse { key, plaintext_key }),
        )
            .into_response(),
        Err(err) => error_response(&err),
    }
}

pub(super) async fn update_key(
    State(state): State<Arc<AdminState>>,
    Path(id): Path<Uuid>,
    Json(patch): Json<VirtualKeyPatch>,
) -> Response {
    let limits = [
        ("rpm_limit", patch.rpm_limit.flatten()),
        ("tpm_limit", patch.tpm_limit.flatten()),
    ];
    if let Err(err) = check_key_settings(patch.allowed_providers.as_deref(), limits) {
        return error_response(&err);
    }
    match state.ledger.update_virtual_key(id, patch).await {
        Ok(key) => (StatusCode::OK, Json(key)).into_response(),
        Err(err) => error_response(&err),
    }
}

pub(super) async fn rotate_key(
    State(state): State<Arc<AdminState>>,
    Path(id): Path<Uuid>,
    body: axum::body::Bytes,
) -> Response {
    let grace = match optional_body::<RotateKeyRequest>(&body) {
        Ok(request) if request.grace_seconds <= MAX_GRACE_SECONDS => request.grace_seconds,
        Ok(_) => {
            return error_response(&GatewayError::BadRequest(format!(
                "grace_seconds must be at most {MAX_GRACE_SECONDS}"
            )));
        }
        Err(err) => return error_response(&err),
    };
    let previous_expires_at = (grace > 0).then(|| Utc::now() + Duration::seconds(i64::from(grace)));
    let (plaintext_key, key_prefix, key_hash) = auth::generate_virtual_key();
    match state
        .ledger
        .rotate_virtual_key(id, key_prefix, key_hash, previous_expires_at)
        .await
    {
        Ok(key) => (
            StatusCode::OK,
            Json(CreateVirtualKeyResponse { key, plaintext_key }),
        )
            .into_response(),
        Err(err) => error_response(&err),
    }
}

pub(super) async fn delete_key(
    State(state): State<Arc<AdminState>>,
    Path(id): Path<Uuid>,
) -> Response {
    deleted(id, state.ledger.delete_virtual_key(id).await)
}

async fn set_enabled(state: &AdminState, id: Uuid, body: &[u8]) -> Result<bool, GatewayError> {
    let enabled = match optional_body::<Option<ToggleKeyRequest>>(body)?.and_then(|r| r.enabled) {
        Some(enabled) => enabled,
        None => {
            let keys = state.store.list_virtual_keys().await?;
            let key = keys.iter().find(|key| key.id == id);
            !key.ok_or_else(|| GatewayError::NotFound(format!("virtual key {id} not found")))?
                .enabled
        }
    };
    state.store.set_virtual_key_enabled(id, enabled).await?;
    Ok(enabled)
}

pub(super) async fn toggle_key(
    State(state): State<Arc<AdminState>>,
    Path(id): Path<Uuid>,
    body: axum::body::Bytes,
) -> Response {
    match set_enabled(&state, id, &body).await {
        Ok(enabled) => (
            StatusCode::OK,
            Json(json!({ "id": id, "enabled": enabled })),
        )
            .into_response(),
        Err(err) => error_response(&err),
    }
}
