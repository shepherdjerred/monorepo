use crate::anthropic_batch::proxy::{BatchProxy, BatchRoute};
use crate::auth;
use crate::catalog::ModelCatalog;
use crate::config::GatewayConfig;
use crate::policy::PolicyEngine;
use crate::types::{
    BillingMode, BudgetPeriod, CallerContext, CapturedTurn, CostBasis, GatewayError, GatewayStore,
    NormalizedUsage, PolicyRejection, Provider, RejectionReason, TelemetrySink,
};
use axum::Router;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::header::{HeaderName, HeaderValue};
use axum::http::{HeaderMap, Request, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::any;
use capture::{TeeCapture, TeeStream};
use chrono::{DateTime, Utc};
use inbound::InboundBody;
use observer::ResponseObserver;
use operation::Operation;
use realtime::{RealtimeSessionMeta, handle_realtime_ws};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Instant;
use tokio::sync::oneshot;
use uuid::Uuid;

mod audio_length;
mod capture;
mod inbound;
mod json_scan;
mod multipart;
mod observer;
mod operation;
mod realtime;

const MAX_REQUEST_BODY_BYTES: usize = 32 * 1024 * 1024;

/// Shared state for the LLM reverse proxy router.
#[derive(Clone)]
pub struct ReverseProxyState {
    pub config: Arc<GatewayConfig>,
    pub store: Arc<dyn GatewayStore>,
    pub policy: Arc<PolicyEngine>,
    pub catalog: Arc<ModelCatalog>,
    pub telemetry: Arc<dyn TelemetrySink>,
    pub http_client: reqwest::Client,
    pub(crate) batches: Option<BatchProxy>,
}

impl ReverseProxyState {
    /// Construct [`ReverseProxyState`] with a default configured `reqwest::Client`.
    pub fn new(
        config: Arc<GatewayConfig>,
        store: Arc<dyn GatewayStore>,
        policy: Arc<PolicyEngine>,
        catalog: Arc<ModelCatalog>,
        telemetry: Arc<dyn TelemetrySink>,
    ) -> Result<Self, GatewayError> {
        let http_client = reqwest::Client::builder()
            .build()
            .map_err(|err| GatewayError::Internal(format!("failed to build http client: {err}")))?;
        Ok(Self {
            config,
            store,
            policy,
            catalog,
            telemetry,
            http_client,
            batches: None,
        })
    }

    /// Share the PostgreSQL ledger with asynchronous Anthropic batch requests.
    pub fn with_anthropic_batch_pool(mut self, pool: sqlx::PgPool) -> Result<Self, GatewayError> {
        self.batches = Some(BatchProxy::new(
            pool,
            self.config.clone(),
            self.catalog.clone(),
        )?);
        Ok(self)
    }
}

/// Build the Axum reverse proxy router for `/openai`, `/anthropic`, `/google`, and `/groq`.
pub fn router(state: Arc<ReverseProxyState>) -> Router {
    Router::new()
        .route("/openai/{*rest}", any(proxy_openai))
        .route("/anthropic/{*rest}", any(proxy_anthropic))
        .route("/google/{*rest}", any(proxy_google))
        .route("/groq/{*rest}", any(proxy_groq))
        .with_state(state)
}

async fn proxy_openai(
    State(state): State<Arc<ReverseProxyState>>,
    Path(rest): Path<String>,
    req: Request<Body>,
) -> Response {
    handle_proxy(state, Provider::Openai, rest, req).await
}

async fn proxy_anthropic(
    State(state): State<Arc<ReverseProxyState>>,
    Path(rest): Path<String>,
    req: Request<Body>,
) -> Response {
    handle_proxy(state, Provider::Anthropic, rest, req).await
}

async fn proxy_google(
    State(state): State<Arc<ReverseProxyState>>,
    Path(rest): Path<String>,
    req: Request<Body>,
) -> Response {
    handle_proxy(state, Provider::Google, rest, req).await
}

async fn proxy_groq(
    State(state): State<Arc<ReverseProxyState>>,
    Path(rest): Path<String>,
    req: Request<Body>,
) -> Response {
    handle_proxy(state, Provider::Groq, rest, req).await
}

async fn handle_proxy(
    state: Arc<ReverseProxyState>,
    route_provider: Provider,
    rest: String,
    req: Request<Body>,
) -> Response {
    let started_at = Utc::now();
    let timer = Instant::now();
    let (mut parts, body) = req.into_parts();

    let (key, extracted) =
        match auth::authenticate_virtual_key(state.store.as_ref(), &parts.headers).await {
            Ok(res) => res,
            Err(err) => return error_response(&err),
        };

    let caller = extracted.into_caller_context(&key);
    if route_provider == Provider::Anthropic {
        match BatchRoute::from_path(&parts.method, &rest) {
            Ok(Some(route)) => {
                let Some(proxy) = &state.batches else {
                    return error_response(&GatewayError::Config(
                        "Anthropic batches require persistent PostgreSQL accounting".to_owned(),
                    ));
                };
                let body = match axum::body::to_bytes(body, MAX_REQUEST_BODY_BYTES).await {
                    Ok(bytes) => bytes,
                    Err(_) => {
                        return error_response(&GatewayError::BadRequest(
                            "failed to read Anthropic batch request body".to_owned(),
                        ));
                    }
                };
                return proxy
                    .handle(route, &caller, &key, &state.policy, &parts.headers, body)
                    .await
                    .unwrap_or_else(|error| error_response(&error));
            }
            Ok(None) => {}
            Err(error) => return error_response(&error),
        }
    }
    let span_id = random_hex_16();
    let trace_id = caller.trace_id.clone().unwrap_or_else(random_hex_32);

    if route_provider == Provider::Openai
        && rest == "v1/realtime"
        && is_websocket_upgrade(&parts.headers)
    {
        return handle_realtime_ws(
            state,
            &mut parts,
            &key,
            RealtimeSessionMeta {
                caller,
                trace_id,
                span_id,
                started_at,
                timer,
            },
        )
        .await;
    }

    let body_bytes = match axum::body::to_bytes(body, MAX_REQUEST_BODY_BYTES).await {
        Ok(b) => b,
        Err(err) => {
            return error_response(&GatewayError::BadRequest(format!(
                "failed to read request body: {err}"
            )));
        }
    };

    let mut inbound = match InboundBody::parse(&parts.headers, body_bytes) {
        Ok(inbound) => inbound,
        Err(err) => return error_response(&err),
    };
    let requested_model = inbound.model().map(str::to_owned).or_else(|| {
        (route_provider == Provider::Google)
            .then(|| extract_google_path_model(&rest))
            .flatten()
    });
    let operation = Operation::infer(&parts.method, &rest);
    let rejections = RejectionRecorder {
        telemetry: state.telemetry.as_ref(),
        caller: &caller.caller,
        provider: route_provider,
    };
    if !key.allowed_models.is_empty() && inbound.hides_model(operation) {
        return rejections
            .refuse(PolicyRejection::new(
                RejectionReason::ModelDenied,
                GatewayError::Forbidden(format!(
                    "virtual key '{}' is limited to certain models and this form names none",
                    key.name
                )),
            ))
            .await;
    }

    let decision = match state
        .policy
        .evaluate_request(
            &key,
            route_provider,
            requested_model.as_deref(),
            inbound.estimated_tokens(),
        )
        .await
    {
        Ok(decision) => decision,
        Err(rejection) => return rejections.refuse(rejection).await,
    };
    rejections.note_soft_limits(&decision.soft_limits_exceeded);

    let target_provider = decision.provider;
    if target_provider == Provider::Anthropic && route_provider != Provider::Anthropic {
        match BatchRoute::from_path(&parts.method, &rest) {
            Ok(Some(_)) => {
                return error_response(&GatewayError::BadRequest(
                    "Anthropic batches require the /anthropic route".to_owned(),
                ));
            }
            Err(error) => return error_response(&error),
            Ok(None) => {}
        }
    }
    let effective_model = decision
        .model
        .clone()
        .or(requested_model.clone())
        .unwrap_or_else(|| "unknown".to_owned());

    let mut effective_rest = rest.clone();
    if decision.alias_applied.is_some()
        && let Some(new_model) = &decision.model
    {
        inbound.rename_model(new_model);
        if target_provider == Provider::Google {
            effective_rest = rewrite_google_path_model(&effective_rest, new_model);
        }
    }

    let upstream_key = match resolve_upstream_key(&state.config, target_provider) {
        Ok(k) => k,
        Err(err) => return error_response(&err),
    };

    let upstream_url = match build_upstream_url(
        &state.config,
        target_provider,
        &effective_rest,
        parts.uri.query(),
    ) {
        Ok(u) => u,
        Err(err) => return error_response(&err),
    };

    let forward_headers = build_upstream_headers(&parts.headers, target_provider, upstream_key);
    let captured_req_headers = sanitize_headers_for_capture(&parts.headers);
    let submitted_usage = inbound.submitted_usage(operation);
    let (outbound_bytes, captured_req_body) = inbound.into_parts();

    let reqwest_method = match reqwest::Method::from_bytes(parts.method.as_str().as_bytes()) {
        Ok(m) => m,
        Err(err) => {
            return error_response(&GatewayError::BadRequest(format!(
                "invalid HTTP method: {err}"
            )));
        }
    };

    let upstream_resp = match state
        .http_client
        .request(reqwest_method, &upstream_url)
        .headers(forward_headers)
        .body(outbound_bytes)
        .send()
        .await
    {
        Ok(r) => r,
        Err(err) => {
            return error_response(&GatewayError::Upstream(format!(
                "upstream {} request failed: {err}",
                target_provider.as_str()
            )));
        }
    };

    let status =
        StatusCode::from_u16(upstream_resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let resp_headers = upstream_resp.headers().clone();
    let content_type = header_value_str(&resp_headers, "content-type");
    let content_encoding = header_value_str(&resp_headers, "content-encoding");
    let captured_resp_headers = sanitize_headers_for_capture(&resp_headers);

    let mut client_resp_headers = HeaderMap::new();
    for (name, value) in &resp_headers {
        if is_hop_by_hop_header(name.as_str()) {
            continue;
        }
        client_resp_headers.append(name.clone(), value.clone());
    }

    let observer = ResponseObserver::new(
        content_type.as_deref(),
        content_encoding.as_deref(),
        operation,
        timer,
    );
    let (tx, rx) = oneshot::channel::<TeeCapture>();
    let finalize_ctx = FinalizeContext {
        store: state.store.clone(),
        catalog: state.catalog.clone(),
        telemetry: state.telemetry.clone(),
        caller,
        trace_id,
        span_id,
        provider: target_provider,
        model: effective_model,
        operation,
        runs_model: operation.runs_model(&parts.method),
        endpoint: format!("/{}/{}", route_provider.as_str(), rest),
        status_code: status.as_u16(),
        started_at,
        timer,
        request_headers: captured_req_headers,
        response_headers: captured_resp_headers,
        request_body: captured_req_body,
        submitted_usage,
        content_type,
        content_encoding,
    };

    tokio::spawn(async move {
        if let Ok(capture) = rx.await {
            finalize_http_turn(finalize_ctx, capture).await;
        }
    });

    let byte_stream = TeeStream::new(upstream_resp.bytes_stream(), observer, tx);
    let mut response = Response::new(Body::from_stream(byte_stream));
    *response.status_mut() = status;
    *response.headers_mut() = client_resp_headers;
    response
}

struct FinalizeContext {
    store: Arc<dyn GatewayStore>,
    catalog: Arc<ModelCatalog>,
    telemetry: Arc<dyn TelemetrySink>,
    caller: CallerContext,
    trace_id: String,
    span_id: String,
    provider: Provider,
    model: String,
    operation: Operation,
    runs_model: bool,
    endpoint: String,
    status_code: u16,
    started_at: DateTime<Utc>,
    timer: Instant,
    request_headers: HashMap<String, String>,
    response_headers: HashMap<String, String>,
    request_body: Value,
    submitted_usage: NormalizedUsage,
    content_type: Option<String>,
    content_encoding: Option<String>,
}

async fn finalize_http_turn(ctx: FinalizeContext, capture: TeeCapture) {
    let ended_at = Utc::now();
    let duration_ms = u64::try_from(ctx.timer.elapsed().as_millis()).unwrap_or(u64::MAX);

    let response_body =
        capture.archived_body(ctx.content_type.as_deref(), ctx.content_encoding.as_deref());
    let mut usage = capture.facts.usage;
    // A provider does not charge for what it refused.
    if ctx.status_code < 400 {
        let submitted = ctx.submitted_usage;
        usage.audio_duration_seconds = usage
            .audio_duration_seconds
            .or(submitted.audio_duration_seconds);
        usage.input_chars = submitted.input_chars;
    }
    let response_model = capture.facts.model;

    let model_for_cost = response_model.as_deref().unwrap_or(&ctx.model);
    let billed = if ctx.operation == Operation::Decisions {
        usage.without_output()
    } else {
        usage.clone()
    };
    let price = ctx
        .catalog
        .price_usage(model_for_cost, &billed, ended_at)
        .or_else(|| ctx.catalog.price_usage(&ctx.model, &billed, ended_at));
    let failed = ctx.status_code >= 400 && !usage.has_priceable_usage();
    let unpriced_basis = if failed || !ctx.runs_model {
        CostBasis::NotApplicable
    } else {
        CostBasis::Unknown
    };
    let mut turn = CapturedTurn {
        trace_id: ctx.trace_id,
        span_id: ctx.span_id,
        parent_span_id: ctx.caller.parent_span_id.clone(),
        billing_mode: BillingMode::Api,
        provider: ctx.provider,
        model: ctx.model,
        response_model,
        operation: ctx.operation.as_str().to_owned(),
        endpoint: ctx.endpoint,
        caller: ctx.caller,
        status_code: ctx.status_code,
        duration_ms,
        usage,
        ttft_ms: capture.facts.ttft_ms,
        catalog_cost_usd: None,
        gross_catalog_cost_usd: None,
        complimentary_discount_usd: 0.0,
        cost_basis: Some(unpriced_basis),
        cost_basis_model: None,
        request_headers: ctx.request_headers,
        response_headers: ctx.response_headers,
        request_body: ctx.request_body,
        response_body,
        started_at: ctx.started_at,
        ended_at,
    };
    if let Some(price) = price {
        turn.apply_price(price);
    }
    record_api_turn(ctx.store.as_ref(), ctx.telemetry.as_ref(), turn).await;
}

/// Counts policy outcomes for one request.
struct RejectionRecorder<'a> {
    telemetry: &'a dyn TelemetrySink,
    caller: &'a str,
    provider: Provider,
}

impl RejectionRecorder<'_> {
    async fn refuse(&self, rejection: PolicyRejection) -> Response {
        if let Some(reason) = rejection.reason {
            self.telemetry
                .record_budget_rejected(self.caller, self.provider, reason)
                .await;
        }
        error_response(&rejection.error)
    }

    fn note_soft_limits(&self, exceeded: &[BudgetPeriod]) {
        for period in exceeded {
            self.telemetry
                .record_soft_limit_exceeded(self.caller, self.provider, *period);
        }
    }
}

async fn record_api_turn(
    store: &dyn GatewayStore,
    telemetry: &dyn TelemetrySink,
    turn: CapturedTurn,
) {
    let model = turn.response_model.as_deref().unwrap_or(&turn.model);
    if let Err(err) = store.record_spend(turn.spend_event(model)).await {
        tracing::error!(error = %err, operation = %turn.operation, "failed to record spend event");
    }
    telemetry.record_turn(turn).await;
}

fn extract_google_path_model(rest: &str) -> Option<String> {
    let idx = rest.find("models/")?;
    let after = &rest[idx + "models/".len()..];
    let model = after.split(':').next()?.trim();
    if model.is_empty() {
        None
    } else {
        Some(model.to_owned())
    }
}

fn rewrite_google_path_model(rest: &str, new_model: &str) -> String {
    let Some(idx) = rest.find("models/") else {
        return rest.to_owned();
    };
    let prefix = &rest[..idx + "models/".len()];
    let after = &rest[idx + "models/".len()..];
    match after.find(':') {
        Some(colon) => format!("{prefix}{new_model}{}", &after[colon..]),
        None => format!("{prefix}{new_model}"),
    }
}

fn resolve_upstream_key(config: &GatewayConfig, provider: Provider) -> Result<&str, GatewayError> {
    let key = match provider {
        Provider::Openai => config.upstream_keys.openai.as_deref(),
        Provider::Anthropic => config.upstream_keys.anthropic.as_deref(),
        Provider::Google => config.upstream_keys.google.as_deref(),
        Provider::Groq => config.upstream_keys.groq.as_deref(),
        other => {
            return Err(GatewayError::Upstream(format!(
                "provider '{}' has no configured reverse-proxy upstream",
                other.as_str()
            )));
        }
    };
    key.filter(|k| !k.trim().is_empty()).ok_or_else(|| {
        GatewayError::Upstream(format!(
            "missing upstream API key for provider '{}'",
            provider.as_str()
        ))
    })
}

fn build_upstream_url(
    config: &GatewayConfig,
    provider: Provider,
    rest: &str,
    query: Option<&str>,
) -> Result<String, GatewayError> {
    let base = match provider {
        Provider::Openai => &config.upstream_urls.openai,
        Provider::Anthropic => &config.upstream_urls.anthropic,
        Provider::Google => &config.upstream_urls.google,
        Provider::Groq => &config.upstream_urls.groq,
        other => {
            return Err(GatewayError::Upstream(format!(
                "provider '{}' has no configured reverse-proxy base URL",
                other.as_str()
            )));
        }
    };

    let base_trimmed = base.trim_end_matches('/');
    let rest_trimmed = rest.trim_start_matches('/');
    let mut url = format!("{base_trimmed}/{rest_trimmed}");

    if let Some(q) = query
        && !q.is_empty()
    {
        if provider == Provider::Google {
            let filtered: Vec<&str> = q
                .split('&')
                .filter(|pair| !pair.starts_with("key="))
                .collect();
            if !filtered.is_empty() {
                url.push('?');
                url.push_str(&filtered.join("&"));
            }
        } else {
            url.push('?');
            url.push_str(q);
        }
    }

    Ok(url)
}

fn build_upstream_headers(
    incoming: &HeaderMap,
    provider: Provider,
    upstream_key: &str,
) -> HeaderMap {
    let mut out = HeaderMap::new();
    let mut client_accepts_gzip = false;
    for (name, value) in incoming {
        let lower = name.as_str().to_ascii_lowercase();
        if lower == "accept-encoding" {
            if value
                .to_str()
                .ok()
                .is_some_and(|v| v.to_ascii_lowercase().contains("gzip"))
            {
                client_accepts_gzip = true;
            }
            continue;
        }
        if is_hop_by_hop_header(&lower)
            || is_client_auth_or_attribution_header(&lower)
            || lower == "content-length"
        {
            continue;
        }
        out.append(name.clone(), value.clone());
    }
    if client_accepts_gzip {
        out.insert(
            HeaderName::from_static("accept-encoding"),
            HeaderValue::from_static("gzip"),
        );
    }

    match provider {
        Provider::Openai | Provider::Groq => {
            if let Ok(val) = HeaderValue::from_str(&format!("Bearer {upstream_key}")) {
                out.insert(HeaderName::from_static("authorization"), val);
            }
        }
        Provider::Anthropic => {
            if let Ok(val) = HeaderValue::from_str(upstream_key) {
                out.insert(HeaderName::from_static("x-api-key"), val);
            }
        }
        Provider::Google => {
            if let Ok(val) = HeaderValue::from_str(upstream_key) {
                out.insert(HeaderName::from_static("x-goog-api-key"), val);
            }
        }
        Provider::Xai | Provider::Meta => {}
    }

    out
}

fn sanitize_headers_for_capture(headers: &HeaderMap) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for (name, value) in headers {
        let lower = name.as_str().to_ascii_lowercase();
        let val_str = if matches!(
            lower.as_str(),
            "authorization"
                | "x-api-key"
                | "x-goog-api-key"
                | "cookie"
                | "set-cookie"
                | "proxy-authorization"
        ) {
            "[REDACTED]".to_owned()
        } else {
            value.to_str().unwrap_or("<non-utf8>").to_owned()
        };
        map.insert(lower, val_str);
    }
    map
}

fn is_hop_by_hop_header(lower_name: &str) -> bool {
    matches!(
        lower_name,
        "host"
            | "connection"
            | "keep-alive"
            | "proxy-authenticate"
            | "proxy-authorization"
            | "te"
            | "trailers"
            | "transfer-encoding"
            | "upgrade"
    )
}

fn is_client_auth_or_attribution_header(lower_name: &str) -> bool {
    matches!(
        lower_name,
        "authorization"
            | "x-api-key"
            | "x-goog-api-key"
            | "x-llm-subject-kind"
            | "x-llm-subject-id"
            | "x-llm-caller"
            | "x-llm-workload"
            | "x-llm-host"
            | "x-llm-session-id"
            | "x-llm-launch-id"
            | "x-hc-terminal"
            | "x-agent-key"
    )
}

fn is_websocket_upgrade(headers: &HeaderMap) -> bool {
    headers
        .get("upgrade")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.eq_ignore_ascii_case("websocket"))
}

fn header_value_str(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(ToOwned::to_owned)
}

fn random_hex_16() -> String {
    let s = Uuid::new_v4().simple().to_string();
    s[..16].to_owned()
}

fn random_hex_32() -> String {
    Uuid::new_v4().simple().to_string()
}

/// Convert a [`GatewayError`] into a structured JSON HTTP [`Response`].
pub fn error_response(err: &GatewayError) -> Response {
    let (status, code) = match err {
        GatewayError::Unauthorized(_) => (StatusCode::UNAUTHORIZED, "unauthorized"),
        GatewayError::Forbidden(_) => (StatusCode::FORBIDDEN, "forbidden"),
        GatewayError::KillSwitched(_) => (StatusCode::FORBIDDEN, "kill_switched"),
        GatewayError::BudgetExceeded(_) => (StatusCode::TOO_MANY_REQUESTS, "budget_exceeded"),
        GatewayError::RateLimited(_) => (StatusCode::TOO_MANY_REQUESTS, "rate_limited"),
        GatewayError::BadRequest(_) => (StatusCode::BAD_REQUEST, "bad_request"),
        GatewayError::NotFound(_) => (StatusCode::NOT_FOUND, "not_found"),
        GatewayError::Upstream(_) => (StatusCode::BAD_GATEWAY, "upstream_error"),
        GatewayError::Config(_)
        | GatewayError::Storage(_)
        | GatewayError::Tls(_)
        | GatewayError::Internal(_) => (StatusCode::INTERNAL_SERVER_ERROR, "internal_error"),
    };

    let body = json!({
        "error": {
            "code": code,
            "message": err.to_string(),
        }
    });

    (status, axum::Json(body)).into_response()
}

#[cfg(all(test, feature = "postgres-tests"))]
mod batch_tests;
#[cfg(test)]
mod pricing_tests;
#[cfg(test)]
mod recording_tests;
#[cfg(test)]
mod test_support;
#[cfg(test)]
mod tests;
