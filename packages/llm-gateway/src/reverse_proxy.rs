use crate::anthropic_batch::proxy::{BatchProxy, BatchRoute};
use crate::auth;
use crate::catalog::ModelCatalog;
use crate::config::GatewayConfig;
use crate::policy::PolicyEngine;
use crate::types::{
    BillingMode, CallerContext, CapturedTurn, CostBasis, GatewayError, GatewayStore,
    NormalizedUsage, Provider, TelemetrySink,
};
use crate::usage::{
    accumulate_usage, extract_usage_from_value, finalize_total_tokens, merge_usage_json,
};
use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::ws::{Message as AxumWsMessage, WebSocket, WebSocketUpgrade};
use axum::extract::{FromRequestParts, Path, State};
use axum::http::header::{HeaderName, HeaderValue};
use axum::http::{HeaderMap, Method, Request, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::any;
use chrono::{DateTime, Utc};
use flate2::read::GzDecoder;
use futures_util::{SinkExt, Stream, StreamExt};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::Read;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Instant;
use tokio::sync::oneshot;
use tokio_tungstenite::tungstenite::Message as TungsteniteMessage;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use uuid::Uuid;

const MAX_REQUEST_BODY_BYTES: usize = 32 * 1024 * 1024;
const MAX_TEE_BYTES: usize = 2 * 1024 * 1024;
const MAX_DECOMPRESSED_BYTES: usize = 8 * 1024 * 1024;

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

    let (mut parsed_json, mut requested_model) = parse_request_json(&parts.headers, &body_bytes);
    if requested_model.is_none() && route_provider == Provider::Google {
        requested_model = extract_google_path_model(&rest);
    }

    let estimated_tokens = if body_bytes.is_empty() {
        0
    } else {
        u64::try_from((body_bytes.len() / 4).max(1)).unwrap_or(1)
    };

    let decision = match state
        .policy
        .evaluate_request(
            &key,
            route_provider,
            requested_model.as_deref(),
            estimated_tokens,
        )
        .await
    {
        Ok(d) => d,
        Err(err) => {
            if matches!(
                err,
                GatewayError::BudgetExceeded(_) | GatewayError::RateLimited(_)
            ) {
                state
                    .telemetry
                    .record_budget_rejected(&caller.caller, route_provider, &err.to_string())
                    .await;
            }
            return error_response(&err);
        }
    };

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
        && target_provider == Provider::Google
        && let Some(new_model) = &decision.model
    {
        effective_rest = rewrite_google_path_model(&effective_rest, new_model);
    }

    let outbound_bytes = rewrite_request_body_if_aliased(
        &body_bytes,
        parsed_json.as_mut(),
        decision.alias_applied.is_some(),
        decision.model.as_deref(),
    );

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
    let captured_req_body = parsed_json.unwrap_or(Value::Null);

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
        operation: infer_operation(&parts.method, &effective_rest),
        endpoint: format!("/{}/{}", route_provider.as_str(), rest),
        status_code: status.as_u16(),
        started_at,
        timer,
        request_headers: captured_req_headers,
        response_headers: captured_resp_headers,
        request_body: captured_req_body,
        content_type,
        content_encoding,
    };

    tokio::spawn(async move {
        if let Ok(capture) = rx.await {
            finalize_http_turn(finalize_ctx, capture).await;
        }
    });

    let byte_stream = TeeStream::new(upstream_resp.bytes_stream(), tx);
    let mut response = Response::new(Body::from_stream(byte_stream));
    *response.status_mut() = status;
    *response.headers_mut() = client_resp_headers;
    response
}

struct RealtimeSessionMeta {
    caller: CallerContext,
    trace_id: String,
    span_id: String,
    started_at: DateTime<Utc>,
    timer: Instant,
}

struct RealtimeBridgeContext {
    state: Arc<ReverseProxyState>,
    meta: RealtimeSessionMeta,
    model: String,
    request_headers: HashMap<String, String>,
}

async fn handle_realtime_ws(
    state: Arc<ReverseProxyState>,
    parts: &mut http::request::Parts,
    key: &crate::types::VirtualKeyRecord,
    meta: RealtimeSessionMeta,
) -> Response {
    let Some(requested_model) = query_param(parts.uri.query(), "model") else {
        return error_response(&GatewayError::BadRequest(
            "realtime sessions require a ?model= query parameter".to_owned(),
        ));
    };
    if let Err(err) = state
        .policy
        .evaluate_request(key, Provider::Openai, Some(&requested_model), 0)
        .await
    {
        if matches!(
            err,
            GatewayError::BudgetExceeded(_) | GatewayError::RateLimited(_)
        ) {
            state
                .telemetry
                .record_budget_rejected(&meta.caller.caller, Provider::Openai, &err.to_string())
                .await;
        }
        return error_response(&err);
    }

    let upstream_key = match resolve_upstream_key(&state.config, Provider::Openai) {
        Ok(k) => k.to_owned(),
        Err(err) => return error_response(&err),
    };

    let ws_upgrade = match WebSocketUpgrade::from_request_parts(parts, &state).await {
        Ok(ws) => ws,
        Err(rejection) => return rejection.into_response(),
    };

    let ws_url = build_ws_upstream_url(&state.config.upstream_urls.openai, parts.uri.query());
    let mut upstream_req = match ws_url.as_str().into_client_request() {
        Ok(r) => r,
        Err(err) => {
            return error_response(&GatewayError::Upstream(format!(
                "invalid realtime ws url: {err}"
            )));
        }
    };

    if let Ok(auth_val) = HeaderValue::from_str(&format!("Bearer {upstream_key}")) {
        upstream_req.headers_mut().insert("authorization", auth_val);
    }
    if let Some(beta) = parts.headers.get("openai-beta") {
        upstream_req
            .headers_mut()
            .insert("openai-beta", beta.clone());
    }
    if let Some(proto) = parts.headers.get("sec-websocket-protocol") {
        upstream_req
            .headers_mut()
            .insert("sec-websocket-protocol", proto.clone());
    }

    let (upstream_ws, _) = match tokio_tungstenite::connect_async(upstream_req).await {
        Ok(conn) => conn,
        Err(err) => {
            return error_response(&GatewayError::Upstream(format!(
                "realtime ws upstream connect failed: {err}"
            )));
        }
    };

    let captured_req_headers = sanitize_headers_for_capture(&parts.headers);
    let bridge_ctx = RealtimeBridgeContext {
        state,
        meta,
        model: requested_model,
        request_headers: captured_req_headers,
    };

    ws_upgrade.on_upgrade(move |client_ws| async move {
        bridge_realtime_websocket(client_ws, upstream_ws, bridge_ctx).await;
    })
}

async fn bridge_realtime_websocket(
    client_ws: WebSocket,
    upstream_ws: tokio_tungstenite::WebSocketStream<
        tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
    >,
    ctx: RealtimeBridgeContext,
) {
    let RealtimeBridgeContext {
        state,
        meta,
        model,
        request_headers,
    } = ctx;
    let RealtimeSessionMeta {
        caller,
        trace_id,
        span_id,
        started_at,
        timer,
    } = meta;
    let (mut client_tx, mut client_rx) = client_ws.split();
    let (mut upstream_tx, mut upstream_rx) = upstream_ws.split();

    let mut total_usage = NormalizedUsage::default();
    let mut response_model: Option<String> = None;

    loop {
        tokio::select! {
            client_msg = client_rx.next() => {
                match client_msg {
                    Some(Ok(msg)) => {
                        if let Some(t_msg) = axum_to_tungstenite(msg)
                            && upstream_tx.send(t_msg).await.is_err()
                        {
                            break;
                        }
                    }
                    _ => break,
                }
            }
            upstream_msg = upstream_rx.next() => {
                match upstream_msg {
                    Some(Ok(msg)) => {
                        if let TungsteniteMessage::Text(ref text) = msg
                            && let Ok(val) = serde_json::from_str::<Value>(text.as_str())
                        {
                            if let Some(m) = val.pointer("/response/model").and_then(Value::as_str) {
                                response_model = Some(m.to_owned());
                            }
                            if val.get("type").and_then(Value::as_str) == Some("response.done")
                                && let Some(usage_val) = val.pointer("/response/usage")
                            {
                                let mut turn_usage = NormalizedUsage::default();
                                merge_usage_json(&mut turn_usage, usage_val);
                                accumulate_usage(&mut total_usage, &turn_usage);
                            }
                        }
                        if let Some(a_msg) = tungstenite_to_axum(msg)
                            && client_tx.send(a_msg).await.is_err()
                        {
                            break;
                        }
                    }
                    _ => break,
                }
            }
        }
    }

    let ended_at = Utc::now();
    let duration_ms = u64::try_from(timer.elapsed().as_millis()).unwrap_or(u64::MAX);
    let model_for_cost = response_model.as_deref().unwrap_or(&model);
    let price = state
        .catalog
        .price_usage(model_for_cost, &total_usage, ended_at)
        .or_else(|| state.catalog.price_usage(&model, &total_usage, ended_at));
    record_api_turn(
        state.store.as_ref(),
        state.telemetry.as_ref(),
        CapturedTurn {
            trace_id,
            span_id,
            parent_span_id: caller.parent_span_id.clone(),
            billing_mode: BillingMode::Api,
            provider: Provider::Openai,
            model,
            response_model,
            operation: "realtime".to_owned(),
            endpoint: "/openai/v1/realtime".to_owned(),
            caller,
            status_code: 101,
            duration_ms,
            usage: total_usage,
            catalog_cost_usd: price.map(|p| p.usd),
            cost_basis: Some(price.map_or(CostBasis::Unknown, |p| p.basis)),
            cost_basis_model: None,
            request_headers,
            response_headers: HashMap::new(),
            request_body: Value::Null,
            response_body: Value::Null,
            started_at,
            ended_at,
        },
    )
    .await;
}

fn axum_to_tungstenite(msg: AxumWsMessage) -> Option<TungsteniteMessage> {
    match msg {
        AxumWsMessage::Text(t) => Some(TungsteniteMessage::Text(t.as_str().into())),
        AxumWsMessage::Binary(b) => Some(TungsteniteMessage::Binary(b)),
        AxumWsMessage::Ping(p) => Some(TungsteniteMessage::Ping(p)),
        AxumWsMessage::Pong(p) => Some(TungsteniteMessage::Pong(p)),
        AxumWsMessage::Close(_) => Some(TungsteniteMessage::Close(None)),
    }
}

fn tungstenite_to_axum(msg: TungsteniteMessage) -> Option<AxumWsMessage> {
    match msg {
        TungsteniteMessage::Text(t) => Some(AxumWsMessage::Text(t.as_str().into())),
        TungsteniteMessage::Binary(b) => Some(AxumWsMessage::Binary(b)),
        TungsteniteMessage::Ping(p) => Some(AxumWsMessage::Ping(p)),
        TungsteniteMessage::Pong(p) => Some(AxumWsMessage::Pong(p)),
        TungsteniteMessage::Close(_) => Some(AxumWsMessage::Close(None)),
        TungsteniteMessage::Frame(_) => None,
    }
}

struct TeeCapture {
    bytes: Vec<u8>,
    truncated: bool,
}

struct TeeStream<S> {
    inner: Pin<Box<S>>,
    buf: Vec<u8>,
    truncated: bool,
    tx: Option<oneshot::Sender<TeeCapture>>,
}

impl<S> TeeStream<S> {
    fn new(inner: S, tx: oneshot::Sender<TeeCapture>) -> Self {
        Self {
            inner: Box::pin(inner),
            buf: Vec::new(),
            truncated: false,
            tx: Some(tx),
        }
    }

    fn flush_capture(&mut self) {
        if let Some(tx) = self.tx.take() {
            let capture = TeeCapture {
                bytes: std::mem::take(&mut self.buf),
                truncated: self.truncated,
            };
            let _ = tx.send(capture);
        }
    }
}

impl<S> Drop for TeeStream<S> {
    fn drop(&mut self) {
        self.flush_capture();
    }
}

impl<S> Stream for TeeStream<S>
where
    S: Stream<Item = Result<Bytes, reqwest::Error>>,
{
    type Item = Result<Bytes, std::io::Error>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        match self.inner.as_mut().poll_next(cx) {
            Poll::Pending => Poll::Pending,
            Poll::Ready(Some(Ok(chunk))) => {
                if self.buf.len() < MAX_TEE_BYTES {
                    let remaining = MAX_TEE_BYTES - self.buf.len();
                    let take_len = chunk.len().min(remaining);
                    self.buf.extend_from_slice(&chunk[..take_len]);
                    if take_len < chunk.len() {
                        self.truncated = true;
                    }
                } else {
                    self.truncated = true;
                }
                Poll::Ready(Some(Ok(chunk)))
            }
            Poll::Ready(Some(Err(err))) => {
                self.flush_capture();
                Poll::Ready(Some(Err(std::io::Error::other(err))))
            }
            Poll::Ready(None) => {
                self.flush_capture();
                Poll::Ready(None)
            }
        }
    }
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
    operation: String,
    endpoint: String,
    status_code: u16,
    started_at: DateTime<Utc>,
    timer: Instant,
    request_headers: HashMap<String, String>,
    response_headers: HashMap<String, String>,
    request_body: Value,
    content_type: Option<String>,
    content_encoding: Option<String>,
}

async fn finalize_http_turn(ctx: FinalizeContext, capture: TeeCapture) {
    let ended_at = Utc::now();
    let duration_ms = u64::try_from(ctx.timer.elapsed().as_millis()).unwrap_or(u64::MAX);

    let decoded_bytes = decode_body_bytes(&capture.bytes, ctx.content_encoding.as_deref());
    let (usage, response_model, response_body) = extract_usage_and_body(
        &decoded_bytes,
        ctx.content_type.as_deref(),
        capture.truncated,
    );

    let model_for_cost = response_model.as_deref().unwrap_or(&ctx.model);
    let price = ctx
        .catalog
        .price_usage(model_for_cost, &usage, ended_at)
        .or_else(|| ctx.catalog.price_usage(&ctx.model, &usage, ended_at));
    record_api_turn(
        ctx.store.as_ref(),
        ctx.telemetry.as_ref(),
        CapturedTurn {
            trace_id: ctx.trace_id,
            span_id: ctx.span_id,
            parent_span_id: ctx.caller.parent_span_id.clone(),
            billing_mode: BillingMode::Api,
            provider: ctx.provider,
            model: ctx.model,
            response_model,
            operation: ctx.operation,
            endpoint: ctx.endpoint,
            caller: ctx.caller,
            status_code: ctx.status_code,
            duration_ms,
            usage,
            catalog_cost_usd: price.map(|p| p.usd),
            cost_basis: Some(price.map_or(CostBasis::Unknown, |p| p.basis)),
            cost_basis_model: None,
            request_headers: ctx.request_headers,
            response_headers: ctx.response_headers,
            request_body: ctx.request_body,
            response_body,
            started_at: ctx.started_at,
            ended_at,
        },
    )
    .await;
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

fn decode_body_bytes(raw: &[u8], content_encoding: Option<&str>) -> Vec<u8> {
    let is_gzip = content_encoding.is_some_and(|enc| enc.to_ascii_lowercase().contains("gzip"));
    if !is_gzip {
        return raw.to_vec();
    }

    let mut decoder = GzDecoder::new(raw);
    let mut out = Vec::new();
    let mut buf = [0_u8; 8192];
    loop {
        match decoder.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                let remaining = MAX_DECOMPRESSED_BYTES.saturating_sub(out.len());
                if remaining == 0 {
                    break;
                }
                let take = n.min(remaining);
                out.extend_from_slice(&buf[..take]);
                if take < n {
                    break;
                }
            }
            Err(_) => return raw.to_vec(),
        }
    }
    out
}

/// Extract normalized usage, optional response model, and parsed response body from JSON or SSE bytes.
pub fn extract_usage_and_body(
    bytes: &[u8],
    content_type: Option<&str>,
    truncated: bool,
) -> (NormalizedUsage, Option<String>, Value) {
    let text = String::from_utf8_lossy(bytes);
    let looks_like_sse = content_type
        .is_some_and(|ct| ct.to_ascii_lowercase().contains("text/event-stream"))
        || text.lines().any(|line| line.starts_with("data:"));

    if looks_like_sse {
        let mut usage = NormalizedUsage::default();
        let mut response_model: Option<String> = None;
        let mut events: Vec<Value> = Vec::new();

        for line in text.lines() {
            let trimmed = line.trim();
            let Some(data) = trimmed.strip_prefix("data:") else {
                continue;
            };
            let payload = data.trim();
            if payload.is_empty() || payload == "[DONE]" {
                continue;
            }
            let Ok(val) = serde_json::from_str::<Value>(payload) else {
                continue;
            };

            if response_model.is_none() {
                response_model = extract_model_name(&val);
            }
            extract_usage_from_value(&mut usage, &val);
            if events.len() < 256 {
                events.push(val);
            }
        }

        finalize_total_tokens(&mut usage);
        let body = json!({
            "sse": true,
            "truncated": truncated,
            "events": events,
        });
        return (usage, response_model, body);
    }

    if let Ok(val) = serde_json::from_slice::<Value>(bytes) {
        let mut usage = NormalizedUsage::default();
        let response_model = extract_model_name(&val);
        extract_usage_from_value(&mut usage, &val);
        finalize_total_tokens(&mut usage);
        return (usage, response_model, val);
    }

    (
        NormalizedUsage::default(),
        None,
        json!({ "truncated": truncated, "raw_bytes": bytes.len() }),
    )
}

fn extract_model_name(val: &Value) -> Option<String> {
    val.get("model")
        .and_then(Value::as_str)
        .or_else(|| val.get("modelVersion").and_then(Value::as_str))
        .or_else(|| val.pointer("/response/model").and_then(Value::as_str))
        .or_else(|| val.pointer("/message/model").and_then(Value::as_str))
        .map(ToOwned::to_owned)
}

fn parse_request_json(headers: &HeaderMap, bytes: &[u8]) -> (Option<Value>, Option<String>) {
    if bytes.is_empty() {
        return (None, None);
    }
    let ct_json = headers
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|ct| ct.to_ascii_lowercase().contains("json"));
    let trimmed = bytes
        .iter()
        .copied()
        .find(|b| !b.is_ascii_whitespace())
        .is_some_and(|b| b == b'{');

    if !ct_json && !trimmed {
        return (None, None);
    }

    match serde_json::from_slice::<Value>(bytes) {
        Ok(val) => {
            let model = val
                .get("model")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned);
            (Some(val), model)
        }
        Err(_) => (None, None),
    }
}

fn rewrite_request_body_if_aliased(
    original: &Bytes,
    parsed_json: Option<&mut Value>,
    alias_applied: bool,
    resolved_model: Option<&str>,
) -> Vec<u8> {
    if !alias_applied {
        return original.to_vec();
    }
    let Some(new_model) = resolved_model else {
        return original.to_vec();
    };
    let Some(val) = parsed_json else {
        return original.to_vec();
    };
    if let Some(obj) = val.as_object_mut()
        && obj.contains_key("model")
    {
        obj.insert("model".to_owned(), Value::String(new_model.to_owned()));
        if let Ok(encoded) = serde_json::to_vec(val) {
            return encoded;
        }
    }
    original.to_vec()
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

fn build_ws_upstream_url(base: &str, query: Option<&str>) -> String {
    let base_trimmed = base.trim_end_matches('/');
    let ws_base = if let Some(rest) = base_trimmed.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = base_trimmed.strip_prefix("http://") {
        format!("ws://{rest}")
    } else {
        base_trimmed.to_owned()
    };

    match query {
        Some(q) if !q.is_empty() => format!("{ws_base}/v1/realtime?{q}"),
        _ => format!("{ws_base}/v1/realtime"),
    }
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
        Provider::Xai | Provider::Meta | Provider::Moonshot => {}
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

fn query_param(query: Option<&str>, key: &str) -> Option<String> {
    let q = query?;
    for pair in q.split('&') {
        if let Some((k, v)) = pair.split_once('=')
            && k == key
            && !v.is_empty()
        {
            return Some(v.to_owned());
        }
    }
    None
}

fn infer_operation(method: &Method, rest: &str) -> String {
    if rest.contains("chat/completions") {
        "chat.completions".to_owned()
    } else if rest.contains("responses") {
        "responses".to_owned()
    } else if rest.contains("messages") {
        "messages".to_owned()
    } else if rest.contains("generateContent") || rest.contains("streamGenerateContent") {
        "generateContent".to_owned()
    } else if rest.contains("embeddings") {
        "embeddings".to_owned()
    } else {
        method.as_str().to_ascii_lowercase()
    }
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
mod tests;
