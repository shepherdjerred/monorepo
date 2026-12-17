use crate::auth;
use crate::catalog::ModelCatalog;
use crate::config::GatewayConfig;
use crate::policy::PolicyEngine;
use crate::types::{
    BillingMode, CallerContext, CapturedTurn, GatewayError, GatewayStore, NormalizedUsage,
    Provider, SpendEventRecord, TelemetrySink,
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
        })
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
    let requested_model = query_param(parts.uri.query(), "model");
    if let Err(err) = state
        .policy
        .evaluate_request(key, Provider::Openai, requested_model.as_deref(), 0)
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

    let effective_model = requested_model.unwrap_or_else(|| "gpt-realtime".to_owned());
    let captured_req_headers = sanitize_headers_for_capture(&parts.headers);
    let bridge_ctx = RealtimeBridgeContext {
        state,
        meta,
        model: effective_model,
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
    let cost_usd = state
        .catalog
        .compute_cost_usd(model_for_cost, &total_usage, ended_at)
        .or_else(|| {
            state
                .catalog
                .compute_cost_usd(&model, &total_usage, ended_at)
        });

    let spend_event = SpendEventRecord {
        id: Uuid::new_v4(),
        virtual_key_id: caller.virtual_key_id,
        caller: caller.caller.clone(),
        host: caller.host.clone(),
        billing_mode: BillingMode::Api,
        provider: Provider::Openai,
        model: model_for_cost.to_owned(),
        usage: total_usage.clone(),
        cost_usd: cost_usd.unwrap_or(0.0),
        status_code: 101,
        duration_ms,
        created_at: ended_at,
    };
    if let Err(err) = state.store.record_spend(spend_event).await {
        tracing::error!(error = %err, "failed to record realtime ws spend event");
    }

    state
        .telemetry
        .record_turn(CapturedTurn {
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
            catalog_cost_usd: cost_usd,
            request_headers,
            response_headers: HashMap::new(),
            request_body: Value::Null,
            response_body: Value::Null,
            started_at,
            ended_at,
        })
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
    let catalog_cost_usd = ctx
        .catalog
        .compute_cost_usd(model_for_cost, &usage, ended_at)
        .or_else(|| ctx.catalog.compute_cost_usd(&ctx.model, &usage, ended_at));

    let spend_event = SpendEventRecord {
        id: Uuid::new_v4(),
        virtual_key_id: ctx.caller.virtual_key_id,
        caller: ctx.caller.caller.clone(),
        host: ctx.caller.host.clone(),
        billing_mode: BillingMode::Api,
        provider: ctx.provider,
        model: model_for_cost.to_owned(),
        usage: usage.clone(),
        cost_usd: catalog_cost_usd.unwrap_or(0.0),
        status_code: ctx.status_code,
        duration_ms,
        created_at: ended_at,
    };

    if let Err(err) = ctx.store.record_spend(spend_event).await {
        tracing::error!(error = %err, "failed to record spend event");
    }

    ctx.telemetry
        .record_turn(CapturedTurn {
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
            catalog_cost_usd,
            request_headers: ctx.request_headers,
            response_headers: ctx.response_headers,
            request_body: ctx.request_body,
            response_body,
            started_at: ctx.started_at,
            ended_at,
        })
        .await;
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

fn extract_usage_from_value(usage: &mut NormalizedUsage, val: &Value) {
    if let Some(u) = val.get("usage") {
        merge_usage_json(usage, u);
    }
    if let Some(u) = val.pointer("/x_groq/usage") {
        merge_usage_json(usage, u);
    }
    if let Some(u) = val.pointer("/response/usage") {
        merge_usage_json(usage, u);
    }
    if let Some(u) = val.pointer("/message/usage") {
        merge_usage_json(usage, u);
    }
    if let Some(u) = val.get("usageMetadata") {
        merge_usage_json(usage, u);
    }
}

fn merge_usage_json(usage: &mut NormalizedUsage, val: &Value) {
    if let Some(v) = val.get("input_tokens").and_then(Value::as_u64) {
        usage.input_tokens = usage.input_tokens.max(v);
    } else if let Some(v) = val.get("prompt_tokens").and_then(Value::as_u64) {
        usage.input_tokens = usage.input_tokens.max(v);
    } else if let Some(v) = val.get("promptTokenCount").and_then(Value::as_u64) {
        usage.input_tokens = usage.input_tokens.max(v);
    }

    if let Some(v) = val.get("cached_input_tokens").and_then(Value::as_u64) {
        usage.cached_input_tokens = usage.cached_input_tokens.max(v);
    } else if let Some(v) = val
        .pointer("/prompt_tokens_details/cached_tokens")
        .and_then(Value::as_u64)
    {
        usage.cached_input_tokens = usage.cached_input_tokens.max(v);
    } else if let Some(v) = val
        .pointer("/input_tokens_details/cached_tokens")
        .and_then(Value::as_u64)
    {
        usage.cached_input_tokens = usage.cached_input_tokens.max(v);
    } else if let Some(v) = val.get("cachedContentTokenCount").and_then(Value::as_u64) {
        usage.cached_input_tokens = usage.cached_input_tokens.max(v);
    }

    if let Some(v) = val.get("cache_read_tokens").and_then(Value::as_u64) {
        usage.cache_read_tokens = usage.cache_read_tokens.max(v);
    } else if let Some(v) = val.get("cache_read_input_tokens").and_then(Value::as_u64) {
        usage.cache_read_tokens = usage.cache_read_tokens.max(v);
    }

    if let Some(v) = val.get("cache_write_tokens").and_then(Value::as_u64) {
        usage.cache_write_tokens = usage.cache_write_tokens.max(v);
    } else if let Some(v) = val
        .get("cache_creation_input_tokens")
        .and_then(Value::as_u64)
    {
        usage.cache_write_tokens = usage.cache_write_tokens.max(v);
    }

    if let Some(v) = val
        .pointer("/cache_creation/ephemeral_5m_input_tokens")
        .and_then(Value::as_u64)
    {
        usage.cache_write_5m_tokens = usage.cache_write_5m_tokens.max(v);
    }
    if let Some(v) = val
        .pointer("/cache_creation/ephemeral_1h_input_tokens")
        .and_then(Value::as_u64)
    {
        usage.cache_write_1h_tokens = usage.cache_write_1h_tokens.max(v);
    }

    if let Some(v) = val.get("output_tokens").and_then(Value::as_u64) {
        usage.output_tokens = usage.output_tokens.max(v);
    } else if let Some(v) = val.get("completion_tokens").and_then(Value::as_u64) {
        usage.output_tokens = usage.output_tokens.max(v);
    } else if let Some(v) = val.get("candidatesTokenCount").and_then(Value::as_u64) {
        usage.output_tokens = usage.output_tokens.max(v);
    }

    if let Some(v) = val.get("reasoning_tokens").and_then(Value::as_u64) {
        usage.reasoning_tokens = usage.reasoning_tokens.max(v);
    } else if let Some(v) = val
        .pointer("/completion_tokens_details/reasoning_tokens")
        .and_then(Value::as_u64)
    {
        usage.reasoning_tokens = usage.reasoning_tokens.max(v);
    } else if let Some(v) = val
        .pointer("/output_tokens_details/reasoning_tokens")
        .and_then(Value::as_u64)
    {
        usage.reasoning_tokens = usage.reasoning_tokens.max(v);
    } else if let Some(v) = val.get("thoughtsTokenCount").and_then(Value::as_u64) {
        usage.reasoning_tokens = usage.reasoning_tokens.max(v);
    }

    if let Some(v) = val.get("total_tokens").and_then(Value::as_u64) {
        usage.total_tokens = usage.total_tokens.max(v);
    } else if let Some(v) = val.get("totalTokenCount").and_then(Value::as_u64) {
        usage.total_tokens = usage.total_tokens.max(v);
    }

    if let Some(tier) = val.get("service_tier").and_then(Value::as_str) {
        usage.service_tier = Some(tier.to_owned());
    }
    if let Some(ws) = val
        .pointer("/server_tool_use/web_search_requests")
        .and_then(Value::as_u64)
    {
        usage.web_search_requests = usage.web_search_requests.max(ws);
    }
    if let Some(cost) = val.get("cost").and_then(Value::as_f64) {
        usage.provider_reported_cost_usd = Some(cost);
    }
}

fn finalize_total_tokens(usage: &mut NormalizedUsage) {
    if usage.total_tokens == 0 {
        usage.total_tokens = usage
            .input_tokens
            .saturating_add(usage.cache_read_tokens)
            .saturating_add(usage.cache_write_tokens)
            .saturating_add(usage.output_tokens);
    }
}

fn accumulate_usage(acc: &mut NormalizedUsage, add: &NormalizedUsage) {
    acc.input_tokens = acc.input_tokens.saturating_add(add.input_tokens);
    acc.cached_input_tokens = acc
        .cached_input_tokens
        .saturating_add(add.cached_input_tokens);
    acc.cache_read_tokens = acc.cache_read_tokens.saturating_add(add.cache_read_tokens);
    acc.cache_write_tokens = acc
        .cache_write_tokens
        .saturating_add(add.cache_write_tokens);
    acc.cache_write_5m_tokens = acc
        .cache_write_5m_tokens
        .saturating_add(add.cache_write_5m_tokens);
    acc.cache_write_1h_tokens = acc
        .cache_write_1h_tokens
        .saturating_add(add.cache_write_1h_tokens);
    acc.output_tokens = acc.output_tokens.saturating_add(add.output_tokens);
    acc.reasoning_tokens = acc.reasoning_tokens.saturating_add(add.reasoning_tokens);
    acc.total_tokens = acc.total_tokens.saturating_add(add.total_tokens);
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::generate_virtual_key;
    use crate::config::{UpstreamKeys, UpstreamUrls};
    use crate::db::MemoryStore;
    use crate::types::{
        BudgetPeriod, CreateVirtualKeyInput, KillSwitchScope, ModelAlias, QuotaSnapshot,
    };
    use async_trait::async_trait;
    use axum::routing::post;
    use std::path::PathBuf;
    use tokio::net::TcpListener;
    use tokio::sync::Mutex;

    #[derive(Default)]
    struct RecordingTelemetry {
        turns: Mutex<Vec<CapturedTurn>>,
        rejections: Mutex<Vec<(String, Provider, String)>>,
    }

    #[async_trait]
    impl TelemetrySink for RecordingTelemetry {
        async fn record_turn(&self, turn: CapturedTurn) {
            self.turns.lock().await.push(turn);
        }

        async fn record_quota(&self, _snapshot: QuotaSnapshot) {}

        async fn record_budget_rejected(&self, caller: &str, provider: Provider, reason: &str) {
            self.rejections
                .lock()
                .await
                .push((caller.to_owned(), provider, reason.to_owned()));
        }
    }

    fn load_test_catalog() -> Result<ModelCatalog, GatewayError> {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../llm-models/src/catalog.json");
        ModelCatalog::from_file(&path)
    }

    fn test_config(openai_url: String) -> GatewayConfig {
        GatewayConfig {
            host: "127.0.0.1".to_owned(),
            port: 0,
            proxy_host: "127.0.0.1".to_owned(),
            proxy_port: 0,
            database_url: None,
            catalog_path: PathBuf::from("catalog.json"),
            admin_token: Some("admin-secret".to_owned()),
            otlp_endpoint: None,
            seaweedfs_endpoint: None,
            seaweedfs_bucket: "llm-archive".to_owned(),
            seaweedfs_access_key: None,
            seaweedfs_secret_key: None,
            seaweedfs_region: "us-east-1".to_owned(),
            ca_cert_path: None,
            ca_key_path: None,
            upstream_urls: UpstreamUrls {
                openai: openai_url,
                ..UpstreamUrls::default()
            },
            upstream_keys: UpstreamKeys {
                openai: Some("sk-real-upstream-openai".to_owned()),
                anthropic: Some("sk-ant-real".to_owned()),
                google: Some("goog-real".to_owned()),
                groq: Some("gsk-real".to_owned()),
            },
            service_name: "llm-gateway-test".to_owned(),
        }
    }

    #[tokio::test]
    async fn sse_passthrough_rewrites_alias_and_captures_usage_and_cost()
    -> Result<(), Box<dyn std::error::Error>> {
        let captured_upstream_req = Arc::new(Mutex::new(None::<(String, Value)>));
        let captured_clone = captured_upstream_req.clone();

        let upstream_app = Router::new().route(
            "/v1/chat/completions",
            post(move |headers: HeaderMap, body: Bytes| {
                let captured = captured_clone.clone();
                async move {
                    let auth_hdr = headers
                        .get("authorization")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or_default()
                        .to_owned();
                    let parsed: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
                    *captured.lock().await = Some((auth_hdr, parsed));

                    let sse_chunks = vec![
                        Ok::<Bytes, std::io::Error>(Bytes::from(
                            "data: {\"id\":\"1\",\"model\":\"gpt-6-luna\",\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n",
                        )),
                        Ok(Bytes::from(
                            "data: {\"id\":\"1\",\"model\":\"gpt-6-luna\",\"usage\":{\"prompt_tokens\":1000,\"prompt_tokens_details\":{\"cached_tokens\":200},\"completion_tokens\":500,\"total_tokens\":1500}}\n\n",
                        )),
                        Ok(Bytes::from("data: [DONE]\n\n")),
                    ];
                    let stream = futures_util::stream::iter(sse_chunks);
                    let mut resp = Response::new(Body::from_stream(stream));
                    resp.headers_mut().insert(
                        HeaderName::from_static("content-type"),
                        HeaderValue::from_static("text/event-stream"),
                    );
                    resp
                }
            }),
        );

        let upstream_listener = TcpListener::bind("127.0.0.1:0").await?;
        let upstream_addr = upstream_listener.local_addr()?;
        tokio::spawn(async move {
            let _ = axum::serve(upstream_listener, upstream_app).await;
        });

        let store = Arc::new(MemoryStore::new());
        let (plaintext, prefix, digest) = generate_virtual_key();
        store
            .create_virtual_key(
                CreateVirtualKeyInput {
                    name: "proxy-tester".to_owned(),
                    workload: "ci".to_owned(),
                    owner: "jerred".to_owned(),
                    allowed_providers: vec!["openai".to_owned()],
                    allowed_models: vec!["gpt-6-luna".to_owned()],
                    rpm_limit: None,
                    tpm_limit: None,
                },
                prefix,
                digest,
            )
            .await?;

        store
            .upsert_alias(ModelAlias {
                alias: "luna-alias".to_owned(),
                target_provider: Provider::Openai,
                target_model: "gpt-6-luna".to_owned(),
                fallback_provider: None,
                fallback_model: None,
                enabled: true,
                updated_at: Utc::now(),
            })
            .await?;

        let telemetry = Arc::new(RecordingTelemetry::default());
        let policy = Arc::new(PolicyEngine::new(store.clone()));
        let catalog = Arc::new(load_test_catalog()?);
        let config = Arc::new(test_config(format!("http://{upstream_addr}")));
        let state = Arc::new(ReverseProxyState::new(
            config,
            store.clone(),
            policy,
            catalog,
            telemetry.clone(),
        )?);

        let gw_listener = TcpListener::bind("127.0.0.1:0").await?;
        let gw_addr = gw_listener.local_addr()?;
        let gw_app = router(state);
        tokio::spawn(async move {
            let _ = axum::serve(gw_listener, gw_app).await;
        });

        let client = reqwest::Client::new();
        let resp = client
            .post(format!("http://{gw_addr}/openai/v1/chat/completions"))
            .header("authorization", format!("Bearer {plaintext}"))
            .header("x-llm-host", "karpathy")
            .json(&json!({
                "model": "luna-alias",
                "stream": true,
                "messages": [{"role": "user", "content": "hello"}]
            }))
            .send()
            .await?;

        assert_eq!(resp.status(), StatusCode::OK);
        let body_text = resp.text().await?;
        assert!(body_text.contains("data: [DONE]"));

        // Verify upstream received real API key and rewritten model
        let captured = captured_upstream_req.lock().await.clone();
        let (auth_hdr, upstream_json) = captured.ok_or("upstream did not receive request")?;
        assert_eq!(auth_hdr, "Bearer sk-real-upstream-openai");
        assert_eq!(
            upstream_json.get("model").and_then(Value::as_str),
            Some("gpt-6-luna")
        );

        // Give the spawned finalize task a brief moment to record turn & spend
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;

        let turns = telemetry.turns.lock().await;
        assert_eq!(turns.len(), 1);
        assert_eq!(turns[0].model, "gpt-6-luna");
        assert_eq!(turns[0].usage.input_tokens, 1000);
        assert_eq!(turns[0].usage.cached_input_tokens, 200);
        assert_eq!(turns[0].usage.output_tokens, 500);
        assert_eq!(turns[0].billing_mode, BillingMode::Api);
        let cost = turns[0].catalog_cost_usd.ok_or("expected catalog cost")?;
        assert!((cost - 0.000332).abs() < 1e-12);

        let summary = store
            .summarize_spend(Utc::now() - chrono::Duration::hours(1))
            .await?;
        assert_eq!(summary.len(), 1);
        assert!((summary[0].total_cost_usd - 0.000332).abs() < 1e-12);
        Ok(())
    }

    #[tokio::test]
    async fn rejects_unauth_kill_switch_403_and_budget_429()
    -> Result<(), Box<dyn std::error::Error>> {
        let store = Arc::new(MemoryStore::new());
        let (plaintext, prefix, digest) = generate_virtual_key();
        let key = store
            .create_virtual_key(
                CreateVirtualKeyInput {
                    name: "budget-tester".to_owned(),
                    workload: "ci".to_owned(),
                    owner: "jerred".to_owned(),
                    allowed_providers: vec!["openai".to_owned()],
                    allowed_models: vec!["gpt-5".to_owned()],
                    rpm_limit: None,
                    tpm_limit: None,
                },
                prefix,
                digest,
            )
            .await?;

        let telemetry = Arc::new(RecordingTelemetry::default());
        let policy = Arc::new(PolicyEngine::new(store.clone()));
        let catalog = Arc::new(load_test_catalog()?);
        let config = Arc::new(test_config("http://127.0.0.1:9".to_owned()));
        let state = Arc::new(ReverseProxyState::new(
            config,
            store.clone(),
            policy,
            catalog,
            telemetry.clone(),
        )?);

        let gw_listener = TcpListener::bind("127.0.0.1:0").await?;
        let gw_addr = gw_listener.local_addr()?;
        let gw_app = router(state);
        tokio::spawn(async move {
            let _ = axum::serve(gw_listener, gw_app).await;
        });

        let client = reqwest::Client::new();
        let url = format!("http://{gw_addr}/openai/v1/chat/completions");

        // 1. Missing/bad key -> 401
        let unauth = client
            .post(&url)
            .header("authorization", "Bearer gw_invalid_0000")
            .json(&json!({"model": "gpt-5"}))
            .send()
            .await?;
        assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

        // 2. Kill switch -> 403
        store
            .upsert_kill_switch(
                KillSwitchScope::Provider,
                "openai".to_owned(),
                "maintenance".to_owned(),
                true,
            )
            .await?;
        let killed = client
            .post(&url)
            .header("authorization", format!("Bearer {plaintext}"))
            .json(&json!({"model": "gpt-5"}))
            .send()
            .await?;
        assert_eq!(killed.status(), StatusCode::FORBIDDEN);

        // Disable kill switch, exceed budget -> 429
        store
            .upsert_kill_switch(
                KillSwitchScope::Provider,
                "openai".to_owned(),
                "clear".to_owned(),
                false,
            )
            .await?;
        store
            .upsert_budget(key.id, BudgetPeriod::Daily, None, 1.0)
            .await?;
        store
            .record_spend(SpendEventRecord {
                id: Uuid::new_v4(),
                virtual_key_id: Some(key.id),
                caller: key.name.clone(),
                host: "local".to_owned(),
                billing_mode: BillingMode::Api,
                provider: Provider::Openai,
                model: "gpt-5".to_owned(),
                usage: NormalizedUsage::default(),
                cost_usd: 1.5,
                status_code: 200,
                duration_ms: 10,
                created_at: Utc::now(),
            })
            .await?;

        let over_budget = client
            .post(&url)
            .header("authorization", format!("Bearer {plaintext}"))
            .json(&json!({"model": "gpt-5"}))
            .send()
            .await?;
        assert_eq!(over_budget.status(), StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(telemetry.rejections.lock().await.len(), 1);

        Ok(())
    }

    #[test]
    fn extracts_anthropic_and_google_usage_metadata() {
        let gemini_bytes = br#"{"modelVersion":"gemini-2.5-flash","usageMetadata":{"promptTokenCount":120,"candidatesTokenCount":45,"thoughtsTokenCount":15,"cachedContentTokenCount":30,"totalTokenCount":180}}"#;
        let (usage, model, _) =
            extract_usage_and_body(gemini_bytes, Some("application/json"), false);
        assert_eq!(model.as_deref(), Some("gemini-2.5-flash"));
        assert_eq!(usage.input_tokens, 120);
        assert_eq!(usage.output_tokens, 45);
        assert_eq!(usage.reasoning_tokens, 15);
        assert_eq!(usage.cached_input_tokens, 30);
        assert_eq!(usage.total_tokens, 180);

        let anthropic_sse = b"event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"model\":\"claude-sonnet-4-5\",\"usage\":{\"input_tokens\":40,\"cache_read_input_tokens\":500,\"cache_creation_input_tokens\":100,\"output_tokens\":1}}}\n\nevent: message_delta\ndata: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":85}}\n\n";
        let (a_usage, a_model, _) =
            extract_usage_and_body(anthropic_sse, Some("text/event-stream"), false);
        assert_eq!(a_model.as_deref(), Some("claude-sonnet-4-5"));
        assert_eq!(a_usage.input_tokens, 40);
        assert_eq!(a_usage.cache_read_tokens, 500);
        assert_eq!(a_usage.cache_write_tokens, 100);
        assert_eq!(a_usage.output_tokens, 85);
    }

    #[tokio::test]
    async fn realtime_ws_bridge_proxies_frames_and_captures_usage()
    -> Result<(), Box<dyn std::error::Error>> {
        let upstream_listener = TcpListener::bind("127.0.0.1:0").await?;
        let upstream_addr = upstream_listener.local_addr()?;

        tokio::spawn(async move {
            if let Ok((stream, _)) = upstream_listener.accept().await
                && let Ok(mut ws) = tokio_tungstenite::accept_async(stream).await
                && let Some(Ok(msg)) = ws.next().await
            {
                let _ = ws.send(msg).await;
                let done_event = json!({
                    "type": "response.done",
                    "response": {
                        "model": "gpt-6-luna",
                        "usage": {
                            "input_tokens": 100,
                            "output_tokens": 50,
                            "total_tokens": 150
                        }
                    }
                });
                let _ = ws
                    .send(TungsteniteMessage::Text(done_event.to_string().into()))
                    .await;
                let _ = ws.close(None).await;
            }
        });

        let store = Arc::new(MemoryStore::new());
        let (plaintext, prefix, digest) = generate_virtual_key();
        store
            .create_virtual_key(
                CreateVirtualKeyInput {
                    name: "ws-tester".to_owned(),
                    workload: "voice".to_owned(),
                    owner: "jerred".to_owned(),
                    allowed_providers: vec!["openai".to_owned()],
                    allowed_models: vec![],
                    rpm_limit: None,
                    tpm_limit: None,
                },
                prefix,
                digest,
            )
            .await?;

        let telemetry = Arc::new(RecordingTelemetry::default());
        let policy = Arc::new(PolicyEngine::new(store.clone()));
        let catalog = Arc::new(load_test_catalog()?);
        let config = Arc::new(test_config(format!("http://{upstream_addr}")));
        let state = Arc::new(ReverseProxyState::new(
            config,
            store,
            policy,
            catalog,
            telemetry.clone(),
        )?);

        let gw_listener = TcpListener::bind("127.0.0.1:0").await?;
        let gw_addr = gw_listener.local_addr()?;
        let gw_app = router(state);
        tokio::spawn(async move {
            let _ = axum::serve(gw_listener, gw_app).await;
        });

        let mut req =
            format!("ws://{gw_addr}/openai/v1/realtime?model=gpt-6-luna").into_client_request()?;
        req.headers_mut().insert(
            "authorization",
            HeaderValue::from_str(&format!("Bearer {plaintext}"))?,
        );

        let (mut client_ws, _) = tokio_tungstenite::connect_async(req).await?;
        client_ws
            .send(TungsteniteMessage::Text("{\"type\":\"ping\"}".into()))
            .await?;

        let first = client_ws.next().await.ok_or("missing echoed ws frame")??;
        assert_eq!(first.into_text()?.as_str(), "{\"type\":\"ping\"}");

        let second = client_ws
            .next()
            .await
            .ok_or("missing response.done ws frame")??;
        assert!(second.into_text()?.contains("response.done"));

        let _ = client_ws.close(None).await;
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;

        let turns = telemetry.turns.lock().await;
        assert_eq!(turns.len(), 1);
        assert_eq!(turns[0].operation, "realtime");
        assert_eq!(turns[0].usage.input_tokens, 100);
        assert_eq!(turns[0].usage.output_tokens, 50);
        Ok(())
    }

    #[test]
    fn normalizes_accept_encoding_and_strips_x_llm_caller() {
        let mut incoming = HeaderMap::new();
        incoming.insert(
            HeaderName::from_static("accept-encoding"),
            HeaderValue::from_static("gzip, deflate, br, zstd"),
        );
        incoming.insert(
            HeaderName::from_static("x-llm-caller"),
            HeaderValue::from_static("storm-brain"),
        );
        let out = build_upstream_headers(&incoming, Provider::Openai, "sk-test");
        assert_eq!(
            out.get("accept-encoding").and_then(|v| v.to_str().ok()),
            Some("gzip")
        );
        assert!(out.get("x-llm-caller").is_none());

        let mut br_only = HeaderMap::new();
        br_only.insert(
            HeaderName::from_static("accept-encoding"),
            HeaderValue::from_static("br, zstd"),
        );
        let out_br = build_upstream_headers(&br_only, Provider::Openai, "sk-test");
        assert!(out_br.get("accept-encoding").is_none());
    }
}
