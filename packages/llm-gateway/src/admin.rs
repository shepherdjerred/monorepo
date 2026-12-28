use crate::admin_reports::{
    TRACE_IMPORT_BODY_LIMIT_BYTES, daily_spend, import_traces, summarize_spend,
};
use crate::admin_usage;
pub use crate::admin_usage::{SessionUsageQueryParams, TraceQueryParams};
use crate::anthropic_batch::proxy::BatchProxy;
use crate::auth;
use crate::catalog::ModelCatalog;
use crate::config::GatewayConfig;
use crate::db::PostgresStore;
use crate::db::report_pool::report_pool;
use crate::finance::Finance;
use crate::parsers::grok::parse_grok_usage_body;
use crate::reports::Reports;
use crate::reverse_proxy::{ReverseProxyState, error_response};
use crate::types::admin::{ACTOR, AdminStore};
use crate::types::{
    BudgetPeriod, FallbackTarget, GatewayError, GatewayStore, KeepSaved, KillSwitchScope,
    ModelAlias, Provider, QuotaSnapshot, default_retry_statuses,
};
use axum::extract::{DefaultBodyLimit, Path, Request, State};
use axum::http::StatusCode;
use axum::http::header::CONTENT_TYPE;
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post};
use axum::{Json, Router};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::Arc;
use uuid::Uuid;

mod audit;
mod batch;
mod budgets;
mod finance;
mod keys;
mod passthrough;
pub(crate) mod reports;
use batch::{
    list_unresolved_batches, reconcile_anthropic_batches, reconcile_anthropic_batches_scoped,
    recover_unresolved_batch,
};
use budgets::{
    delete_budget, delete_shared_budget, list_budgets, list_shared_budgets, upsert_budget,
    upsert_shared_budget,
};
pub use keys::{CreateVirtualKeyResponse, KeyWithUsage};

/// Shared state for the gateway health and admin HTTP API.
#[derive(Clone)]
pub struct AdminState {
    pub config: Arc<GatewayConfig>,
    pub store: Arc<dyn GatewayStore>,
    pub ledger: Arc<dyn AdminStore>,
    pub catalog: Arc<ModelCatalog>,
    pub ca_cert_pem: Option<String>,
    /// The same data as `store` and `ledger`, over the connections for reports.
    pub(crate) report_store: Arc<dyn GatewayStore>,
    pub(crate) report_ledger: Arc<dyn AdminStore>,
    batches: Option<BatchProxy>,
    reports: Option<Reports>,
    finance: Option<Finance>,
}

impl AdminState {
    /// Construct [`AdminState`]; `catalog` prices imported legacy traces.
    #[must_use]
    pub fn new(
        config: Arc<GatewayConfig>,
        store: Arc<dyn GatewayStore>,
        ledger: Arc<dyn AdminStore>,
        catalog: Arc<ModelCatalog>,
    ) -> Self {
        Self {
            config,
            report_store: store.clone(),
            report_ledger: ledger.clone(),
            store,
            ledger,
            catalog,
            ca_cert_pem: None,
            batches: None,
            reports: None,
            finance: None,
        }
    }

    /// Reconcile batch usage on the same ledger as the public gateway.
    #[must_use]
    pub fn with_anthropic_batch_proxy(mut self, proxy: &ReverseProxyState) -> Self {
        self.batches.clone_from(&proxy.batches);
        self
    }

    /// Serve reports and finances, which only PostgreSQL can answer.
    #[must_use]
    pub fn with_postgres(mut self, pool: sqlx::PgPool) -> Self {
        let reports = report_pool(&pool);
        let report_store = Arc::new(PostgresStore::new(reports.clone()));
        self.report_store = report_store.clone();
        self.report_ledger = report_store;
        let catalog = &self.catalog;
        self.finance = Some(Finance::new(pool.clone(), reports.clone(), catalog.clone()));
        self.reports = Some(Reports::new(reports, pool, catalog.clone()));
        self
    }

    /// Attach the public CA certificate PEM served on `GET /ca.pem`.
    #[must_use]
    pub fn with_ca_cert_pem(mut self, ca_cert_pem: String) -> Self {
        self.ca_cert_pem = Some(ca_cert_pem);
        self
    }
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
    /// Left as it is when absent.
    pub fallback_chain: Option<Vec<FallbackTarget>>,
    /// Left as it is when absent.
    pub retry_on_statuses: Option<Vec<u16>>,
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
        .route("/keys", get(keys::list_keys).post(keys::create_key))
        .route(
            "/keys/{id}",
            patch(keys::update_key).delete(keys::delete_key),
        )
        .route("/keys/{id}/toggle", post(keys::toggle_key))
        .route("/keys/{id}/rotate", post(keys::rotate_key))
        .route(
            "/budgets",
            get(list_budgets).post(upsert_budget).put(upsert_budget),
        )
        .route("/budgets/{id}", delete(delete_budget))
        .route("/shared-budgets/{id}", delete(delete_shared_budget))
        .route(
            "/shared-budgets",
            get(list_shared_budgets)
                .post(upsert_shared_budget)
                .put(upsert_shared_budget),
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
        .route("/kill-switches/{id}", delete(delete_kill_switch))
        .route(
            "/connect-passthrough",
            get(passthrough::list).put(passthrough::set),
        )
        .route("/connect-passthrough/{host}", delete(passthrough::delete))
        .route("/audit-log", get(audit::list_audit_log))
        .route(
            "/quotas",
            get(list_quotas).post(upsert_quota).put(upsert_quota),
        )
        .route(
            "/priorities",
            get(list_priorities).post(set_priority).put(set_priority),
        )
        .route("/traces", get(admin_usage::query_traces))
        .route("/traces/{trace_id}", get(reports::trace))
        .route("/sessions", get(reports::sessions))
        .route("/sessions/{session_key}/turns", get(reports::session_turns))
        .route("/facets", get(reports::facets))
        .route("/catalog", get(reports::catalog))
        .route("/finance/summary", get(finance::summary))
        .route("/finance/daily", get(finance::daily))
        .route("/finance/plans", get(finance::plans))
        .route("/finance/plans/{provider}", patch(finance::update_plan))
        .route(
            "/finance/grants",
            get(finance::grants).post(finance::add_grant),
        )
        .route("/finance/grants/{id}", delete(finance::delete_grant))
        .route(
            "/finance/balance-snapshots",
            get(finance::balance_snapshots).post(finance::add_balance_snapshot),
        )
        .route("/finance/backfill", post(finance::backfill))
        .route("/budgets/totals-check", get(reports::check_budget_totals))
        .route("/fleet/parity", get(reports::fleet_parity))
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
        .route(
            "/internal/v1/billing/reconcile",
            post(finance::ingest_bills).layer(middleware::from_fn_with_state(
                state.clone(),
                finance::require_billing_token,
            )),
        )
        .route(
            "/internal/v1/billing/balance-snapshots",
            get(finance::balance_snapshots).layer(middleware::from_fn_with_state(
                state.clone(),
                finance::require_billing_token,
            )),
        )
        .route(
            "/internal/v1/spend/backfill",
            post(finance::backfill).layer(middleware::from_fn_with_state(
                state.clone(),
                finance::require_batch_token,
            )),
        )
        .route(
            "/internal/v1/budgets/totals-check",
            post(reports::check_budget_totals).layer(middleware::from_fn_with_state(
                state.clone(),
                finance::require_batch_token,
            )),
        )
        .route(
            "/internal/v1/fleet/heartbeat",
            post(reports::heartbeat)
                .layer(DefaultBodyLimit::max(reports::HEARTBEAT_BODY_LIMIT_BYTES))
                .layer(middleware::from_fn_with_state(
                    state.clone(),
                    reports::require_heartbeat_token,
                )),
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
    match audit::actor(req.headers()) {
        Ok(actor) => ACTOR.scope(actor, next.run(req)).await,
        Err(err) => error_response(&err),
    }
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
    let keep = KeepSaved {
        fallback_chain: req.fallback_chain.is_none(),
        retry_on_statuses: req.retry_on_statuses.is_none(),
    };
    let alias = ModelAlias {
        alias: req.alias,
        target_provider: req.target_provider.into(),
        target_model: req.target_model,
        fallback_provider: req.fallback_provider.map(Into::into),
        fallback_model: req.fallback_model,
        fallback_chain: req.fallback_chain.unwrap_or_default(),
        retry_on_statuses: req.retry_on_statuses.unwrap_or_else(default_retry_statuses),
        enabled: req.enabled.unwrap_or(true),
        updated_at: Utc::now(),
    };
    if let Err(err) = alias.check_routing() {
        return error_response(&err);
    }
    match state.store.update_alias(alias, keep).await {
        Ok(saved) => (StatusCode::OK, Json(saved)).into_response(),
        Err(err) => error_response(&err),
    }
}

async fn delete_alias(State(state): State<Arc<AdminState>>, Path(alias): Path<String>) -> Response {
    deleted(&alias, state.store.delete_alias(&alias).await)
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

async fn delete_kill_switch(
    State(state): State<Arc<AdminState>>,
    Path(id): Path<Uuid>,
) -> Response {
    deleted(id, state.ledger.delete_kill_switch(id).await)
}

fn deleted(id: impl Serialize, outcome: Result<(), GatewayError>) -> Response {
    match outcome {
        Ok(()) => (StatusCode::OK, Json(json!({ "deleted": id }))).into_response(),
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
        match QuotaSnapshot::parse_update(body) {
            Ok(snapshot) => snapshot,
            Err(err) => return error_response(&err),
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

#[cfg(all(test, feature = "postgres-tests"))]
mod connection_tests;
#[cfg(test)]
mod heartbeat_tests;
#[cfg(test)]
mod read_tests;
#[cfg(test)]
pub(crate) mod tests;
#[cfg(test)]
mod write_tests;
