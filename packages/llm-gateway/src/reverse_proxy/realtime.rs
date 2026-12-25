//! The Realtime WebSocket bridge: one session, one recorded turn.

use super::{
    RejectionRecorder, ReverseProxyState, error_response, record_api_turn, resolve_upstream_key,
    sanitize_headers_for_capture,
};
use crate::types::{
    BillingMode, CallerContext, CapturedTurn, CostBasis, GatewayError, GatewayStore,
    NormalizedUsage, Provider, VirtualKeyRecord,
};
use crate::usage::{accumulate_usage, extract_usage_from_value};
use axum::extract::FromRequestParts;
use axum::extract::ws::{Message as AxumWsMessage, WebSocket, WebSocketUpgrade};
use axum::http::HeaderValue;
use axum::response::{IntoResponse, Response};
use chrono::{DateTime, Utc};
use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use std::collections::HashMap;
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

struct RealtimeBridgeContext {
    state: Arc<ReverseProxyState>,
    meta: RealtimeSessionMeta,
    model: String,
    /// Set when the session's tokens count against a rate limit.
    rate_limited_key: Option<Uuid>,
    request_headers: HashMap<String, String>,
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
    let bridge_ctx = RealtimeBridgeContext {
        state,
        meta,
        model,
        rate_limited_key,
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
        rate_limited_key,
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
    let mut unpriced_basis = CostBasis::NotApplicable;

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
                            if val.get("type").and_then(Value::as_str) == Some("response.done") {
                                if val.pointer("/response/status").and_then(Value::as_str) == Some("completed") {
                                    unpriced_basis = CostBasis::Unknown;
                                }
                                let mut turn_usage = NormalizedUsage::default();
                                extract_usage_from_value(&mut turn_usage, &val);
                                accumulate_usage(&mut total_usage, &turn_usage);
                                if let Some(key_id) = rate_limited_key {
                                    count_session_tokens(state.store.as_ref(), key_id, &turn_usage)
                                        .await;
                                }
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
    if total_usage.has_priceable_usage() {
        unpriced_basis = CostBasis::Unknown;
    }
    let mut turn = CapturedTurn {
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
        ttft_ms: None,
        catalog_cost_usd: None,
        gross_catalog_cost_usd: None,
        complimentary_discount_usd: 0.0,
        cost_basis: Some(unpriced_basis),
        cost_basis_model: None,
        fallback_count: 0,
        tier_rate_missing: false,
        request_headers,
        response_headers: HashMap::new(),
        request_body: Value::Null,
        response_body: Value::Null,
        started_at,
        ended_at,
    };
    if let Some(price) = price {
        turn.apply_price(price);
    }
    record_api_turn(state.store.as_ref(), state.telemetry.as_ref(), turn).await;
}

/// A session is admitted before it has used any tokens, so each response counts when it finishes.
async fn count_session_tokens(store: &dyn GatewayStore, key_id: Uuid, usage: &NormalizedUsage) {
    let tokens = i64::try_from(usage.total_tokens).unwrap_or(i64::MAX);
    if let Err(err) = store.adjust_rate_tokens(key_id, None, tokens).await {
        tracing::warn!(error = %err, "failed to count realtime tokens");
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
