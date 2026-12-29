//! The Realtime WebSocket bridge. Each response of a session is a recorded turn of its own.

use super::recording::{estimated_cost_usd, estimated_response};
use super::{
    RejectionRecorder, ReverseProxyState, error_response, random_hex_16, record_api_turn,
    resolve_upstream_key, sanitize_headers_for_capture,
};
use crate::types::{
    BillingMode, CallerContext, CapturedTurn, CostBasis, GatewayError, GatewayStore,
    NormalizedUsage, Provider, VirtualKeyRecord,
};
use crate::usage::extract_usage_from_value;
use axum::extract::FromRequestParts;
use axum::extract::ws::{Message as AxumWsMessage, WebSocket, WebSocketUpgrade};
use axum::http::HeaderValue;
use axum::response::{IntoResponse, Response};
use chrono::{DateTime, Utc};
use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use std::collections::HashMap;
use std::pin::pin;
use std::sync::Arc;
use std::time::Instant;
use tokio_tungstenite::tungstenite::Message as TungsteniteMessage;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use uuid::Uuid;

pub(super) struct RealtimeSessionMeta {
    pub(super) caller: CallerContext,
    pub(super) trace_id: String,
    pub(super) span_id: String,
    pub(super) started_at: DateTime<Utc>,
    pub(super) timer: Instant,
}

/// A session and what it has recorded so far.
struct RealtimeSession {
    state: Arc<ReverseProxyState>,
    meta: RealtimeSessionMeta,
    model: String,
    /// Set when the session's tokens count against a rate limit.
    rate_limited_key: Option<Uuid>,
    request_headers: HashMap<String, String>,
    response_model: Option<String>,
    /// The provider is working on a response, which it charges for.
    responding: bool,
    has_recorded: bool,
    /// What the last response used.
    last_usage: Option<NormalizedUsage>,
}

pub(super) async fn handle_realtime_ws(
    state: Arc<ReverseProxyState>,
    parts: &mut http::request::Parts,
    key: &VirtualKeyRecord,
    meta: RealtimeSessionMeta,
) -> Response {
    let query = parts.uri.query().unwrap_or_default();
    let Some(requested_model) = requested_model(query) else {
        return error_response(&GatewayError::BadRequest(
            "realtime sessions require a ?model= query parameter".to_owned(),
        ));
    };
    let rejections = RejectionRecorder {
        telemetry: state.telemetry.as_ref(),
        caller: &meta.caller.caller,
        provider: Provider::Openai,
    };
    let decision = match state
        .policy
        .evaluate_request(key, Provider::Openai, Some(&requested_model), 0)
        .await
    {
        Ok(decision) => decision,
        Err(rejection) => return rejections.refuse(rejection).await,
    };
    if decision.provider != Provider::Openai {
        return error_response(&GatewayError::BadRequest(format!(
            "model alias '{requested_model}' targets provider '{}', which has no realtime route",
            decision.provider.as_str()
        )));
    }
    rejections.note_soft_limits(&decision.soft_limits_exceeded);
    let model = decision.model.unwrap_or(requested_model);
    let rate_limited_key = decision.admission.map(|admission| admission.key_id);

    let upstream_key = match resolve_upstream_key(&state.config, Provider::Openai) {
        Ok(k) => k.to_owned(),
        Err(err) => return error_response(&err),
    };

    let ws_url = match upstream_ws_url(&state.config.upstream_urls.openai, query, &model) {
        Ok(url) => url,
        Err(err) => return error_response(&err),
    };
    let ws_upgrade = match WebSocketUpgrade::from_request_parts(parts, &state).await {
        Ok(ws) => ws,
        Err(rejection) => return rejection.into_response(),
    };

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
    // The upgraded connection is no longer one that the server waits for.
    let held = state.lifecycle.hold();
    let session = RealtimeSession {
        state,
        meta,
        model,
        rate_limited_key,
        request_headers: captured_req_headers,
        response_model: None,
        responding: false,
        has_recorded: false,
        last_usage: None,
    };

    ws_upgrade.on_upgrade(move |client_ws| async move {
        bridge_realtime_websocket(client_ws, upstream_ws, session).await;
        drop(held);
    })
}

async fn bridge_realtime_websocket(
    client_ws: WebSocket,
    upstream_ws: tokio_tungstenite::WebSocketStream<
        tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
    >,
    mut session: RealtimeSession,
) {
    let (mut client_tx, mut client_rx) = client_ws.split();
    let (mut upstream_tx, mut upstream_rx) = upstream_ws.split();
    let lifecycle = session.state.lifecycle.clone();
    let mut expired = pin!(lifecycle.clone().expired());

    loop {
        tokio::select! {
            () = &mut expired => break,
            () = lifecycle.closing(), if !session.responding => {
                let _ = client_tx.send(AxumWsMessage::Close(None)).await;
                break;
            }
            client_msg = client_rx.next() => {
                let Some(Ok(msg)) = client_msg else { break };
                if lifecycle.is_closing() && may_start_response(&msg) {
                    continue;
                }
                if let Some(msg) = axum_to_tungstenite(msg)
                    && upstream_tx.send(msg).await.is_err()
                {
                    break;
                }
            }
            upstream_msg = upstream_rx.next() => {
                let Some(Ok(msg)) = upstream_msg else { break };
                if let TungsteniteMessage::Text(text) = &msg
                    && let Ok(event) = serde_json::from_str(text.as_str())
                {
                    session.observe(&event).await;
                }
                if let Some(msg) = tungstenite_to_axum(msg)
                    && client_tx.send(msg).await.is_err()
                {
                    break;
                }
            }
        }
    }
    session.end().await;
}

impl RealtimeSession {
    /// Take from a server event what there is to record.
    async fn observe(&mut self, event: &Value) {
        if let Some(model) = event.pointer("/response/model").and_then(Value::as_str) {
            self.response_model = Some(model.to_owned());
        }
        match event.get("type").and_then(Value::as_str) {
            Some("response.created") => {
                self.responding = true;
                self.restart_timer();
            }
            Some("response.done") => {
                let mut usage = NormalizedUsage::default();
                extract_usage_from_value(&mut usage, event);
                if let Some(key_id) = self.rate_limited_key {
                    count_session_tokens(self.state.store.as_ref(), key_id, &usage).await;
                }
                let status = event.pointer("/response/status").and_then(Value::as_str);
                let ran = status == Some("completed") || usage.has_priceable_usage();
                self.record(usage, ran).await;
                self.responding = false;
                self.restart_timer();
            }
            _ => {}
        }
    }

    fn restart_timer(&mut self) {
        self.meta.started_at = Utc::now();
        self.meta.timer = Instant::now();
    }

    /// Record a response that was cut off, or that there was none in the whole session.
    async fn end(mut self) {
        if self.responding || !self.has_recorded {
            self.record(NormalizedUsage::default(), self.responding)
                .await;
        }
    }

    /// Record one response. Without a price it is `unknown` if a model `ran`.
    async fn record(&mut self, usage: NormalizedUsage, ran: bool) {
        let ended_at = Utc::now();
        let catalog = &self.state.catalog;
        let model_for_cost = self.response_model.as_deref().unwrap_or(&self.model);
        let price = catalog
            .price_usage(model_for_cost, &usage, ended_at)
            .or_else(|| catalog.price_usage(&self.model, &usage, ended_at));
        let estimate = if ran && price.is_none() && !usage.has_priceable_usage() {
            let usage = estimated_response(self.last_usage.as_ref());
            estimated_cost_usd(catalog, [model_for_cost, &self.model], &usage, ended_at)
        } else {
            None
        };
        if usage.has_priceable_usage() {
            self.last_usage = Some(usage.clone());
        }
        let span_id = if self.has_recorded {
            random_hex_16()
        } else {
            self.meta.span_id.clone()
        };
        self.has_recorded = true;
        let mut turn = CapturedTurn {
            trace_id: self.meta.trace_id.clone(),
            span_id,
            parent_span_id: self.meta.caller.parent_span_id.clone(),
            billing_mode: BillingMode::Api,
            provider: Provider::Openai,
            model: self.model.clone(),
            response_model: self.response_model.clone(),
            operation: "realtime".to_owned(),
            endpoint: "/openai/v1/realtime".to_owned(),
            caller: self.meta.caller.clone(),
            status_code: 101,
            duration_ms: u64::try_from(self.meta.timer.elapsed().as_millis()).unwrap_or(u64::MAX),
            usage,
            ttft_ms: None,
            catalog_cost_usd: None,
            gross_catalog_cost_usd: None,
            complimentary_discount_usd: 0.0,
            cost_basis: Some(if ran {
                CostBasis::Unknown
            } else {
                CostBasis::NotApplicable
            }),
            cost_basis_model: None,
            fallback_count: 0,
            tier_rate_missing: false,
            request_headers: self.request_headers.clone(),
            response_headers: HashMap::new(),
            request_body: Value::Null,
            response_body: Value::Null,
            started_at: self.meta.started_at,
            ended_at,
        };
        if let Some(price) = price {
            turn.apply_price(price);
        }
        record_api_turn(
            self.state.store.as_ref(),
            self.state.telemetry.as_ref(),
            turn,
            estimate,
        )
        .await;
    }
}

/// A session is admitted before it has used any tokens, so each response counts when it finishes.
async fn count_session_tokens(store: &dyn GatewayStore, key_id: Uuid, usage: &NormalizedUsage) {
    let tokens = i64::try_from(usage.total_tokens).unwrap_or(i64::MAX);
    if let Err(err) = store.adjust_rate_tokens(key_id, None, tokens).await {
        tracing::warn!(error = %err, "failed to count realtime tokens");
    }
}

/// Whether a client message may lead to another response. Audio may too, as the provider can
/// answer when the speaker stops.
fn may_start_response(msg: &AxumWsMessage) -> bool {
    match msg {
        AxumWsMessage::Text(text) => !serde_json::from_str::<Value>(text)
            .is_ok_and(|event| event["type"] == "response.cancel"),
        AxumWsMessage::Binary(_) => true,
        AxumWsMessage::Ping(_) | AxumWsMessage::Pong(_) | AxumWsMessage::Close(_) => false,
    }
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

fn requested_model(query: &str) -> Option<String> {
    let url = reqwest::Url::parse(&format!("ws://gateway/?{query}")).ok()?;
    url.query_pairs()
        .find(|(name, value)| name == "model" && !value.is_empty())
        .map(|(_, model)| model.into_owned())
}

/// The upstream session URL, asking for `model` wherever the client asked for one.
fn upstream_ws_url(base: &str, query: &str, model: &str) -> Result<reqwest::Url, GatewayError> {
    // `http` maps to `ws` and `https` to `wss`.
    let base = base.trim_end_matches('/').replacen("http", "ws", 1);
    let mut url = reqwest::Url::parse(&format!("{base}/v1/realtime?{query}"))
        .map_err(|err| GatewayError::Upstream(format!("invalid realtime ws url: {err}")))?;
    let pairs: Vec<(String, String)> = url
        .query_pairs()
        .map(|(name, value)| {
            let value = if name == "model" {
                model.to_owned()
            } else {
                value.into_owned()
            };
            (name.into_owned(), value)
        })
        .collect();
    url.query_pairs_mut().clear().extend_pairs(pairs);
    Ok(url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upstream_url_names_only_the_resolved_model() -> Result<(), GatewayError> {
        let url = |base, query| upstream_ws_url(base, query, "gpt/x&y").map(|u| u.to_string());
        assert_eq!(
            url("https://api.example.com/", "a=1&mod%65l=v&model=w")?,
            "wss://api.example.com/v1/realtime?a=1&model=gpt%2Fx%26y&model=gpt%2Fx%26y"
        );
        assert_eq!(
            url("http://127.0.0.1:1", "model=v")?,
            "ws://127.0.0.1:1/v1/realtime?model=gpt%2Fx%26y"
        );
        assert_eq!(
            requested_model("a=1&model=&mod%65l=v%2D1").as_deref(),
            Some("v-1")
        );
        assert_eq!(requested_model("a=1"), None);
        Ok(())
    }
}
