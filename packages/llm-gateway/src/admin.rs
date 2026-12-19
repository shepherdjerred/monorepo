use crate::auth;
use crate::config::GatewayConfig;
use crate::parsers::grok::parse_grok_usage_body;
use crate::reverse_proxy::error_response;
use crate::types::{
    BillingMode, BudgetPeriod, CreateVirtualKeyInput, GatewayError, GatewayStore, KillSwitchScope,
    ModelAlias, Provider, QuotaSnapshot, TraceQuery, VirtualKeyRecord,
};
use axum::extract::{Path, Query, Request, State};
use axum::http::StatusCode;
use axum::http::header::CONTENT_TYPE;
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::Arc;
use uuid::Uuid;

/// Shared state for the gateway health and admin HTTP API.
#[derive(Clone)]
pub struct AdminState {
    pub config: Arc<GatewayConfig>,
    pub store: Arc<dyn GatewayStore>,
    pub ca_cert_pem: Option<String>,
}

impl AdminState {
    /// Construct [`AdminState`] from configuration and store.
    #[must_use]
    pub fn new(config: Arc<GatewayConfig>, store: Arc<dyn GatewayStore>) -> Self {
        Self {
            config,
            store,
            ca_cert_pem: None,
        }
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

#[derive(Debug, Clone, Deserialize)]
pub struct TraceQueryParams {
    pub limit: Option<i64>,
    pub provider: Option<String>,
    pub billing_mode: Option<String>,
    pub caller: Option<String>,
    pub session_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SpendQueryParams {
    pub since: Option<DateTime<Utc>>,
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
        .route("/traces", get(query_traces))
        .route("/spend", get(summarize_spend))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            require_admin_auth,
        ));

    Router::new()
        .route("/healthz", get(healthz))
        .route("/readyz", get(readyz))
        .route("/ca.pem", get(ca_pem))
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

async fn query_traces(
    State(state): State<Arc<AdminState>>,
    Query(params): Query<TraceQueryParams>,
) -> Response {
    let provider = match params.provider.as_deref().map(Provider::parse).transpose() {
        Ok(p) => p,
        Err(err) => return error_response(&err),
    };
    let billing_mode = match params
        .billing_mode
        .as_deref()
        .map(parse_billing_mode_param)
        .transpose()
    {
        Ok(m) => m,
        Err(err) => return error_response(&err),
    };

    let query = TraceQuery {
        limit: params.limit,
        provider,
        billing_mode,
        caller: params.caller,
        session_id: params.session_id,
    };

    match state.store.query_traces(query).await {
        Ok(rows) => (StatusCode::OK, Json(rows)).into_response(),
        Err(err) => error_response(&err),
    }
}

async fn summarize_spend(
    State(state): State<Arc<AdminState>>,
    Query(params): Query<SpendQueryParams>,
) -> Response {
    let since = params
        .since
        .unwrap_or_else(|| Utc::now() - Duration::hours(24));
    match state.store.summarize_spend(since).await {
        Ok(rows) => (StatusCode::OK, Json(rows)).into_response(),
        Err(err) => error_response(&err),
    }
}

fn parse_billing_mode_param(raw: &str) -> Result<BillingMode, GatewayError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "api" => Ok(BillingMode::Api),
        "subscription" => Ok(BillingMode::Subscription),
        other => Err(GatewayError::BadRequest(format!(
            "invalid billing_mode '{other}'"
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{UpstreamKeys, UpstreamUrls};
    use crate::db::MemoryStore;
    use crate::types::{
        BudgetPolicy, KillSwitch, ProviderPriority, SpendSummaryRow, TraceArchiveRow,
    };
    use std::path::PathBuf;
    use tokio::net::TcpListener;

    fn test_admin_config() -> GatewayConfig {
        GatewayConfig {
            host: "127.0.0.1".to_owned(),
            port: 0,
            proxy_host: "127.0.0.1".to_owned(),
            proxy_port: 0,
            database_url: None,
            catalog_path: PathBuf::from("catalog.json"),
            admin_token: Some("super-secret-admin".to_owned()),
            otlp_endpoint: None,
            seaweedfs_endpoint: None,
            seaweedfs_bucket: "llm-archive".to_owned(),
            seaweedfs_access_key: None,
            seaweedfs_secret_key: None,
            seaweedfs_region: "us-east-1".to_owned(),
            ca_cert_path: None,
            ca_key_path: None,
            upstream_urls: UpstreamUrls::default(),
            upstream_keys: UpstreamKeys {
                openai: None,
                anthropic: None,
                google: None,
                groq: None,
            },
            service_name: "llm-gateway-admin-test".to_owned(),
        }
    }

    #[tokio::test]
    async fn health_ready_and_admin_crud_endpoints() -> Result<(), Box<dyn std::error::Error>> {
        let store = Arc::new(MemoryStore::new());
        let state = Arc::new(AdminState::new(Arc::new(test_admin_config()), store));
        let app = router(state);

        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let addr = listener.local_addr()?;
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let client = reqwest::Client::new();
        let base = format!("http://{addr}");

        let health = client.get(format!("{base}/healthz")).send().await?;
        assert_eq!(health.status(), StatusCode::OK);
        let ready = client.get(format!("{base}/readyz")).send().await?;
        assert_eq!(ready.status(), StatusCode::OK);
        let ca_missing = client.get(format!("{base}/ca.pem")).send().await?;
        assert_eq!(ca_missing.status(), StatusCode::NOT_FOUND);

        // Unauthorized without bearer token
        let unauth = client.get(format!("{base}/admin/v1/keys")).send().await?;
        assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

        // Create key
        let created_resp = client
            .post(format!("{base}/admin/v1/keys"))
            .bearer_auth("super-secret-admin")
            .json(&json!({
                "name": "admin-created",
                "workload": "cli",
                "owner": "jerred",
                "allowed_providers": ["openai"],
                "allowed_models": ["gpt-5"],
                "rpm_limit": 30,
                "tpm_limit": 10000
            }))
            .send()
            .await?;
        assert_eq!(created_resp.status(), StatusCode::CREATED);
        let created: CreateVirtualKeyResponse = created_resp.json().await?;
        assert!(created.plaintext_key.starts_with("gw_"));

        // Toggle key off
        let toggle_resp = client
            .post(format!("{base}/admin/v1/keys/{}/toggle", created.key.id))
            .bearer_auth("super-secret-admin")
            .json(&json!({ "enabled": false }))
            .send()
            .await?;
        assert_eq!(toggle_resp.status(), StatusCode::OK);

        // Upsert budget
        let budget_resp = client
            .post(format!("{base}/admin/v1/budgets"))
            .bearer_auth("super-secret-admin")
            .json(&json!({
                "virtual_key_id": created.key.id,
                "period": "daily",
                "soft_limit_usd": 1.0,
                "hard_limit_usd": 5.0
            }))
            .send()
            .await?;
        assert_eq!(budget_resp.status(), StatusCode::OK);
        let budget: BudgetPolicy = budget_resp.json().await?;
        assert_eq!(budget.period, BudgetPeriod::Daily);

        // Upsert & delete alias
        let alias_resp = client
            .post(format!("{base}/admin/v1/aliases"))
            .bearer_auth("super-secret-admin")
            .json(&json!({
                "alias": "smart",
                "target_provider": "anthropic",
                "target_model": "claude-sonnet-4-5"
            }))
            .send()
            .await?;
        assert_eq!(alias_resp.status(), StatusCode::OK);

        let del_resp = client
            .delete(format!("{base}/admin/v1/aliases/smart"))
            .bearer_auth("super-secret-admin")
            .send()
            .await?;
        assert_eq!(del_resp.status(), StatusCode::OK);

        // Kill switch
        let ks_resp = client
            .post(format!("{base}/admin/v1/kill-switches"))
            .bearer_auth("super-secret-admin")
            .json(&json!({
                "scope": "provider",
                "target": "groq",
                "reason": "outage",
                "active": true
            }))
            .send()
            .await?;
        assert_eq!(ks_resp.status(), StatusCode::OK);
        let ks: KillSwitch = ks_resp.json().await?;
        assert!(ks.active);

        // Priorities, quotas, traces, spend
        let prio_resp = client
            .post(format!("{base}/admin/v1/priorities"))
            .bearer_auth("super-secret-admin")
            .json(&json!({ "provider": "anthropic", "priority": 1 }))
            .send()
            .await?;
        assert_eq!(prio_resp.status(), StatusCode::OK);
        let prios: Vec<ProviderPriority> = client
            .get(format!("{base}/admin/v1/priorities"))
            .bearer_auth("super-secret-admin")
            .send()
            .await?
            .json()
            .await?;
        assert_eq!(prios.len(), 1);

        let traces: Vec<TraceArchiveRow> = client
            .get(format!("{base}/admin/v1/traces"))
            .bearer_auth("super-secret-admin")
            .send()
            .await?
            .json()
            .await?;
        assert!(traces.is_empty());

        let spend: Vec<SpendSummaryRow> = client
            .get(format!("{base}/admin/v1/spend"))
            .bearer_auth("super-secret-admin")
            .send()
            .await?
            .json()
            .await?;
        assert!(spend.is_empty());

        Ok(())
    }

    #[tokio::test]
    async fn ca_pem_endpoint_serves_configured_certificate()
    -> Result<(), Box<dyn std::error::Error>> {
        let store = Arc::new(MemoryStore::new());
        let sample_pem = "-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----\n";
        let state = Arc::new(
            AdminState::new(Arc::new(test_admin_config()), store)
                .with_ca_cert_pem(sample_pem.to_owned()),
        );
        let app = router(state);

        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let addr = listener.local_addr()?;
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let resp = reqwest::Client::new()
            .get(format!("http://{addr}/ca.pem"))
            .send()
            .await?;
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(resp.text().await?, sample_pem);
        Ok(())
    }

    #[tokio::test]
    async fn grok_usage_body_records_the_weekly_plan() -> Result<(), Box<dyn std::error::Error>> {
        let store = Arc::new(MemoryStore::new());
        let state = Arc::new(AdminState::new(Arc::new(test_admin_config()), store));
        let app = router(state);
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let addr = listener.local_addr()?;
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let client = reqwest::Client::new();
        let base = format!("http://{addr}");
        let posted = client
            .post(format!("{base}/admin/v1/quotas"))
            .bearer_auth("super-secret-admin")
            .json(&json!({
                "status": "ok",
                "plan": "Premium",
                "period": "weekly",
                "usedPercent": 29.28,
                "resetsAt": "2026-12-25T04:43:42Z",
                "partialFailure": null
            }))
            .send()
            .await?;
        assert_eq!(posted.status(), StatusCode::OK);

        let quotas: Vec<QuotaSnapshot> = client
            .get(format!("{base}/admin/v1/quotas"))
            .bearer_auth("super-secret-admin")
            .send()
            .await?
            .json()
            .await?;
        assert_eq!(quotas.len(), 1);
        assert_eq!(quotas[0].provider, crate::types::Provider::Xai);
        assert_eq!(quotas[0].plan_tier.as_deref(), Some("Premium"));
        assert_eq!(quotas[0].source_cli, "grok-usage");
        assert_eq!(quotas[0].windows.len(), 1);
        assert_eq!(quotas[0].windows[0].window_id, "weekly");
        assert!((quotas[0].windows[0].used_percent - 29.28).abs() < 0.000_001);
        assert_eq!(
            quotas[0].windows[0].resets_at.map(|t| t.to_rfc3339()),
            Some("2026-12-25T04:43:42+00:00".to_owned())
        );
        Ok(())
    }
}
