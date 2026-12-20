use crate::admin_reports::{
    TRACE_IMPORT_BODY_LIMIT_BYTES, daily_spend, import_traces, summarize_spend,
};
use crate::admin_usage;
pub use crate::admin_usage::{SessionUsageQueryParams, TraceQueryParams};
use crate::anthropic_batch::proxy::BatchProxy;
use crate::auth;
use crate::catalog::ModelCatalog;
use crate::config::GatewayConfig;
use crate::parsers::grok::parse_grok_usage_body;
use crate::reverse_proxy::{ReverseProxyState, error_response};
use crate::types::{
    BudgetPeriod, CreateVirtualKeyInput, GatewayError, GatewayStore, KillSwitchScope, ModelAlias,
    Provider, QuotaSnapshot, SpendLedger, VirtualKeyRecord,
};
use axum::extract::{DefaultBodyLimit, Path, Query, Request, State};
use axum::http::StatusCode;
use axum::http::header::CONTENT_TYPE;
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::Arc;
use uuid::Uuid;

mod batch;
use batch::{
    list_unresolved_batches, reconcile_anthropic_batches, reconcile_anthropic_batches_scoped,
    recover_unresolved_batch,
};

/// Shared state for the gateway health and admin HTTP API.
#[derive(Clone)]
pub struct AdminState {
    pub config: Arc<GatewayConfig>,
    pub store: Arc<dyn GatewayStore>,
    pub ledger: Arc<dyn SpendLedger>,
    pub catalog: Arc<ModelCatalog>,
    pub ca_cert_pem: Option<String>,
    batches: Option<BatchProxy>,
}

impl AdminState {
    /// Construct [`AdminState`]; `catalog` prices imported legacy traces.
    #[must_use]
    pub fn new(
        config: Arc<GatewayConfig>,
        store: Arc<dyn GatewayStore>,
        ledger: Arc<dyn SpendLedger>,
        catalog: Arc<ModelCatalog>,
    ) -> Self {
        Self {
            config,
            store,
            ledger,
            catalog,
            ca_cert_pem: None,
            batches: None,
        }
    }

    /// Reconcile batch usage on the same ledger as the public gateway.
    #[must_use]
    pub fn with_anthropic_batch_proxy(mut self, proxy: &ReverseProxyState) -> Self {
        self.batches.clone_from(&proxy.batches);
        self
    }

    /// Attach the public CA certificate PEM served on `GET /ca.pem`.
    #[must_use]
    pub fn with_ca_cert_pem(mut self, ca_cert_pem: String) -> Self {
        self.ca_cert_pem = Some(ca_cert_pem);
        self
    }
}

/// Response returned when creating a new virtual key (includes one-time plaintext secret).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateVirtualKeyResponse {
    pub key: VirtualKeyRecord,
    pub plaintext_key: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ToggleKeyRequest {
    pub enabled: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct BudgetQueryParams {
    pub key_id: Option<Uuid>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpsertBudgetRequest {
    pub virtual_key_id: Uuid,
    pub period: BudgetPeriod,
    pub soft_limit_usd: Option<f64>,
    pub hard_limit_usd: f64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpsertAliasRequest {
    pub alias: String,
    pub target_provider: Provider,
    pub target_model: String,
    pub fallback_provider: Option<Provider>,
    pub fallback_model: Option<String>,
    pub enabled: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpsertKillSwitchRequest {
    pub scope: KillSwitchScope,
    pub target: String,
    pub reason: Option<String>,
    pub active: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SetPriorityRequest {
    pub provider: Provider,
    pub priority: i32,
}

/// Build the Axum router containing `/healthz`, `/readyz`, and bearer-protected `/admin/v1/*` routes.
pub fn router(state: Arc<AdminState>) -> Router {
    let admin_routes = Router::new()
        .route("/keys", get(list_keys).post(create_key))
        .route("/keys/{id}/toggle", post(toggle_key))
        .route(
            "/budgets",
            get(list_budgets).post(upsert_budget).put(upsert_budget),
        )
        .route(
            "/aliases",
            get(list_aliases).post(upsert_alias).put(upsert_alias),
        )
        .route("/aliases/{alias}", delete(delete_alias))
        .route(
            "/kill-switches",
            get(list_kill_switches)
                .post(upsert_kill_switch)
                .put(upsert_kill_switch),
        )
        .route(
            "/quotas",
            get(list_quotas).post(upsert_quota).put(upsert_quota),
        )
        .route(
            "/priorities",
            get(list_priorities).post(set_priority).put(set_priority),
        )
        .route("/traces", get(admin_usage::query_traces))
        .route(
            "/traces/import",
            post(import_traces).layer(DefaultBodyLimit::max(TRACE_IMPORT_BODY_LIMIT_BYTES)),
        )
        .route("/spend", get(summarize_spend))
        .route("/spend/daily", get(daily_spend))
        .route("/usage/sessions", get(admin_usage::summarize_session_usage))
        .route(
            "/anthropic-batches/reconcile",
            post(reconcile_anthropic_batches),
        )
        .route(
            "/anthropic-batches/unresolved",
            get(list_unresolved_batches),
        )
        .route(
            "/anthropic-batches/unresolved/{id}/recover",
            post(recover_unresolved_batch),
        )
        .layer(middleware::from_fn_with_state(
            state.clone(),
            require_admin_auth,
        ));

    Router::new()
        .route("/healthz", get(healthz))
        .route("/readyz", get(readyz))
        .route("/ca.pem", get(ca_pem))
        .route(
            "/internal/v1/anthropic-batches/reconcile",
            post(reconcile_anthropic_batches_scoped),
        )
        .nest("/admin/v1", admin_routes)
        .with_state(state)
}

async fn require_admin_auth(
    State(state): State<Arc<AdminState>>,
    req: Request,
    next: Next,
) -> Response {
    if let Err(err) = auth::verify_admin_token(req.headers(), state.config.admin_token.as_deref()) {
        return error_response(&err);
    }
    next.run(req).await
}

async fn healthz() -> Response {
    (StatusCode::OK, Json(json!({ "status": "ok" }))).into_response()
}

async fn ca_pem(State(state): State<Arc<AdminState>>) -> Response {
    match &state.ca_cert_pem {
        Some(pem) => (
            StatusCode::OK,
            [(CONTENT_TYPE, "application/x-pem-file")],
            pem.clone(),
        )
            .into_response(),
        None => error_response(&GatewayError::NotFound(
            "gateway CA certificate is not configured".to_owned(),
        )),
    }
}

async fn readyz(State(state): State<Arc<AdminState>>) -> Response {
    match state.store.health_check().await {
        Ok(()) => (StatusCode::OK, Json(json!({ "status": "ready" }))).into_response(),
        Err(err) => (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "status": "not_ready", "error": err.to_string() })),
        )
            .into_response(),
    }
}

async fn list_keys(State(state): State<Arc<AdminState>>) -> Response {
    match state.store.list_virtual_keys().await {
        Ok(keys) => (StatusCode::OK, Json(keys)).into_response(),
        Err(err) => error_response(&err),
    }
}

async fn create_key(
    State(state): State<Arc<AdminState>>,
    Json(input): Json<CreateVirtualKeyInput>,
) -> Response {
    if input.name.trim().is_empty() {
        return error_response(&GatewayError::BadRequest(
            "virtual key name must not be empty".to_owned(),
        ));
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

async fn toggle_key(
    State(state): State<Arc<AdminState>>,
    Path(id): Path<Uuid>,
    body: axum::body::Bytes,
) -> Response {
    let explicit_enabled = if body.is_empty() {
        None
    } else {
        match serde_json::from_slice::<ToggleKeyRequest>(&body) {
            Ok(req) => req.enabled,
            Err(err) => {
                return error_response(&GatewayError::BadRequest(format!(
                    "invalid toggle payload: {err}"
                )));
            }
        }
    };

    let target_enabled = match explicit_enabled {
        Some(v) => v,
        None => match state.store.list_virtual_keys().await {
            Ok(keys) => match keys.into_iter().find(|k| k.id == id) {
                Some(existing) => !existing.enabled,
                None => {
                    return error_response(&GatewayError::NotFound(format!(
                        "virtual key {id} not found"
                    )));
                }
            },
            Err(err) => return error_response(&err),
        },
    };

    match state
        .store
        .set_virtual_key_enabled(id, target_enabled)
        .await
    {
        Ok(()) => (
            StatusCode::OK,
            Json(json!({ "id": id, "enabled": target_enabled })),
        )
            .into_response(),
        Err(err) => error_response(&err),
    }
}

async fn list_budgets(
    State(state): State<Arc<AdminState>>,
    Query(query): Query<BudgetQueryParams>,
) -> Response {
    match state.store.list_budgets(query.key_id).await {
        Ok(budgets) => (StatusCode::OK, Json(budgets)).into_response(),
        Err(err) => error_response(&err),
    }
}

async fn upsert_budget(
    State(state): State<Arc<AdminState>>,
    Json(req): Json<UpsertBudgetRequest>,
) -> Response {
    if !req.hard_limit_usd.is_finite() || req.hard_limit_usd < 0.0 {
        return error_response(&GatewayError::BadRequest(
            "hard_limit_usd must be finite and >= 0".to_owned(),
        ));
    }
    if let Some(soft) = req.soft_limit_usd
        && (!soft.is_finite() || soft < 0.0)
    {
        return error_response(&GatewayError::BadRequest(
            "soft_limit_usd must be finite and >= 0".to_owned(),
        ));
    }

    match state
        .store
        .upsert_budget(
            req.virtual_key_id,
            req.period,
            req.soft_limit_usd,
            req.hard_limit_usd,
        )
        .await
    {
        Ok(budget) => (StatusCode::OK, Json(budget)).into_response(),
        Err(err) => error_response(&err),
    }
}

async fn list_aliases(State(state): State<Arc<AdminState>>) -> Response {
    match state.store.list_aliases().await {
        Ok(aliases) => (StatusCode::OK, Json(aliases)).into_response(),
        Err(err) => error_response(&err),
    }
}

async fn upsert_alias(
    State(state): State<Arc<AdminState>>,
    Json(req): Json<UpsertAliasRequest>,
) -> Response {
    if req.alias.trim().is_empty() || req.target_model.trim().is_empty() {
        return error_response(&GatewayError::BadRequest(
            "alias and target_model must not be empty".to_owned(),
        ));
    }
    let alias = ModelAlias {
        alias: req.alias,
        target_provider: req.target_provider,
        target_model: req.target_model,
        fallback_provider: req.fallback_provider,
        fallback_model: req.fallback_model,
        enabled: req.enabled.unwrap_or(true),
        updated_at: Utc::now(),
    };
    match state.store.upsert_alias(alias).await {
        Ok(saved) => (StatusCode::OK, Json(saved)).into_response(),
        Err(err) => error_response(&err),
    }
}

async fn delete_alias(State(state): State<Arc<AdminState>>, Path(alias): Path<String>) -> Response {
    match state.store.delete_alias(&alias).await {
        Ok(()) => (StatusCode::OK, Json(json!({ "deleted": alias }))).into_response(),
        Err(err) => error_response(&err),
    }
}

async fn list_kill_switches(State(state): State<Arc<AdminState>>) -> Response {
    match state.store.list_kill_switches().await {
        Ok(switches) => (StatusCode::OK, Json(switches)).into_response(),
        Err(err) => error_response(&err),
    }
}

async fn upsert_kill_switch(
    State(state): State<Arc<AdminState>>,
    Json(req): Json<UpsertKillSwitchRequest>,
) -> Response {
    match state
        .store
        .upsert_kill_switch(
            req.scope,
            req.target,
            req.reason.unwrap_or_default(),
            req.active,
        )
        .await
    {
        Ok(ks) => (StatusCode::OK, Json(ks)).into_response(),
        Err(err) => error_response(&err),
    }
}

async fn list_quotas(State(state): State<Arc<AdminState>>) -> Response {
    match state.store.list_quotas().await {
        Ok(quotas) => (StatusCode::OK, Json(quotas)).into_response(),
        Err(err) => error_response(&err),
    }
}

async fn upsert_quota(
    State(state): State<Arc<AdminState>>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    let snapshot = if body.get("usedPercent").is_some()
        && body.get("period").is_some()
        && body.get("status").is_some()
    {
        match parse_grok_usage_body(&body, "herdr", Utc::now()) {
            Ok(snapshot) => snapshot,
            Err(err) => return error_response(&err),
        }
    } else {
        match serde_json::from_value::<QuotaSnapshot>(body) {
            Ok(snapshot) => snapshot,
            Err(err) => {
                return error_response(&GatewayError::BadRequest(format!(
                    "quota snapshot is invalid: {err}"
                )));
            }
        }
    };
    match state.store.upsert_quota_snapshot(snapshot).await {
        Ok(()) => (StatusCode::OK, Json(json!({ "status": "recorded" }))).into_response(),
        Err(err) => error_response(&err),
    }
}

async fn list_priorities(State(state): State<Arc<AdminState>>) -> Response {
    match state.store.list_priorities().await {
        Ok(priorities) => (StatusCode::OK, Json(priorities)).into_response(),
        Err(err) => error_response(&err),
    }
}

async fn set_priority(
    State(state): State<Arc<AdminState>>,
    Json(req): Json<SetPriorityRequest>,
) -> Response {
    match state.store.set_priority(req.provider, req.priority).await {
        Ok(()) => (
            StatusCode::OK,
            Json(json!({ "provider": req.provider, "priority": req.priority })),
        )
            .into_response(),
        Err(err) => error_response(&err),
    }
}

#[cfg(test)]
pub(crate) mod tests;
