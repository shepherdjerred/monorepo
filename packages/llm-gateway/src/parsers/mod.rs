pub mod agy;
pub(crate) mod agy_quota;
pub mod claude;
pub mod codex;
pub mod cursor;
pub mod grok;
pub mod muse;
mod readable;
pub(crate) mod responses;

use crate::catalog::{ModelCatalog, PricedCost};
use crate::tls::strip_port;
use crate::types::{
    AgyQuotaResponse, BillingMode, CallerContext, CapturedTurn, NormalizedUsage, Provider,
    QuotaSnapshot,
};
use chrono::{DateTime, TimeZone, Utc};
use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::collections::HashMap;
use std::io::Read;
use uuid::Uuid;

const MAX_DECOMPRESSED_BYTES: usize = 8 * 1024 * 1024;
const GZIP_MAGIC: [u8; 2] = [0x1f, 0x8b];

/// Result of parsing an intercepted HTTP or WebSocket exchange.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ParsedExchange {
    pub turn: Option<CapturedTurn>,
    pub quotas: Vec<QuotaSnapshot>,
    #[serde(skip)]
    pub agy_quota_response: Option<AgyQuotaResponse>,
}

/// Borrowed HTTP request/response pair passed to provider parsers.
#[derive(Debug, Clone)]
pub struct HttpExchange<'a> {
    pub host: &'a str,
    pub method: &'a str,
    pub path: &'a str,
    pub status_code: u16,
    pub request_headers: &'a HashMap<String, String>,
    pub response_headers: &'a HashMap<String, String>,
    pub request_body: &'a [u8],
    pub response_body: &'a [u8],
    pub caller_host: &'a str,
    pub started_at: DateTime<Utc>,
    pub ended_at: DateTime<Utc>,
}

/// Direction of a captured WebSocket text frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WsDirection {
    ClientToServer,
    ServerToClient,
}

/// A single captured WebSocket text frame.
#[derive(Debug, Clone)]
pub struct WsFrame<'a> {
    pub direction: WsDirection,
    pub text: &'a str,
    pub timestamp: DateTime<Utc>,
}

/// Borrowed WebSocket handshake and frame sequence passed to provider parsers.
#[derive(Debug, Clone)]
pub struct WsExchange<'a> {
    pub host: &'a str,
    pub path: &'a str,
    pub handshake_headers: &'a HashMap<String, String>,
    pub frames: &'a [WsFrame<'a>],
    pub caller_host: &'a str,
    pub started_at: DateTime<Utc>,
    pub ended_at: DateTime<Utc>,
}

/// A single Server-Sent Events (SSE) message extracted from a streaming response body.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SseEvent {
    pub event: Option<String>,
    pub data: String,
}

/// Whether the host's parser reads request and response bodies.
#[must_use]
pub fn reads_bodies(host: &str) -> bool {
    !strip_port(host).eq_ignore_ascii_case(cursor::HOST)
}

/// Dispatch an intercepted HTTP exchange to the matching provider parser.
#[must_use]
pub fn parse_http_exchange(exchange: &HttpExchange<'_>) -> ParsedExchange {
    readable::parse_http_bodies(exchange, parse_readable)
}

fn parse_readable(exchange: &HttpExchange<'_>) -> ParsedExchange {
    match strip_port(exchange.host).to_ascii_lowercase().as_str() {
        "api.anthropic.com" => claude::parse_http(exchange),
        "chatgpt.com" => codex::parse_http(exchange),
        "daily-cloudcode-pa.googleapis.com" => agy::parse_http(exchange),
        "cli-chat-proxy.grok.com" => grok::parse_http(exchange),
        "api.meta.ai" => muse::parse_http(exchange),
        cursor::HOST => cursor::parse_http(exchange),
        _ => ParsedExchange::default(),
    }
}

/// Shadow catalog cost for a captured subscription turn. Antigravity names models with a
/// thinking-level suffix (`claude-opus-5-5-medium`) the catalog does not carry, so a Google turn
/// that misses on its raw name is priced as its base model.
#[must_use]
pub fn price_captured_turn(catalog: &ModelCatalog, turn: &CapturedTurn) -> Option<f64> {
    crate::pricing::price_subscription_turn(catalog, turn).map(|price| price.usd)
}

pub(crate) fn price_subscription_usage<'a>(
    catalog: &'a ModelCatalog,
    provider: Provider,
    model: &str,
    usage: &NormalizedUsage,
    at: DateTime<Utc>,
) -> Option<PricedCost<'a>> {
    if provider == Provider::Meta && model == "muse-wonder-1.0-contributor" {
        // Meta publishes a Standard API rate for Wonder and no Contributor API rate.
        let basis_model = "muse-wonder-1.0";
        return catalog
            .price_usage(basis_model, usage, at)
            .map(|price| price.with_api_equivalent_model(basis_model));
    }
    let model = if provider == Provider::Google {
        model.strip_prefix("models/").unwrap_or(model)
    } else {
        model
    };
    if provider == Provider::Google
        && let Some(entry) = catalog.pricing_entry(model)
        && entry.provider == Provider::Google
        && entry.pricing_aliases.is_some()
    {
        return catalog
            .price_usage(&entry.id, usage, at)
            .map(|price| price.with_api_equivalent_model(&entry.id));
    }
    catalog.price_usage(model, usage, at).or_else(|| {
        let base = agy::catalog_model_id(model);
        if provider == Provider::Google
            && base != model
            && catalog
                .get(base)
                .is_some_and(|entry| entry.pricing_aliases.is_none())
        {
            catalog.price_usage(base, usage, at)
        } else {
            None
        }
    })
}

/// Dispatch an intercepted WebSocket exchange to the matching provider parser.
#[must_use]
pub fn parse_ws_exchange(exchange: &WsExchange<'_>) -> ParsedExchange {
    match strip_port(exchange.host).to_ascii_lowercase().as_str() {
        "chatgpt.com" => readable::parse_ws_frames(exchange, codex::parse_ws),
        _ => ParsedExchange::default(),
    }
}

/// Extract Server-Sent Events (`event:` and `data:` lines) from a response payload.
#[must_use]
pub fn extract_sse_events(body: &[u8]) -> Vec<SseEvent> {
    let text = String::from_utf8_lossy(body);
    let mut events = Vec::new();
    let mut current_event: Option<String> = None;
    let mut data_lines: Vec<String> = Vec::new();

    for raw_line in text.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if line.is_empty() {
            if !data_lines.is_empty() {
                events.push(SseEvent {
                    event: current_event.take(),
                    data: data_lines.join("\n"),
                });
                data_lines.clear();
            } else {
                current_event = None;
            }
            continue;
        }
        if line.starts_with(':') {
            continue;
        }
        if let Some(rest) = line.strip_prefix("event:") {
            let val = rest.strip_prefix(' ').unwrap_or(rest).trim();
            current_event = if val.is_empty() {
                None
            } else {
                Some(val.to_owned())
            };
        } else if let Some(rest) = line.strip_prefix("data:") {
            let val = rest.strip_prefix(' ').unwrap_or(rest);
            data_lines.push(val.to_owned());
        }
    }

    if !data_lines.is_empty() {
        events.push(SseEvent {
            event: current_event,
            data: data_lines.join("\n"),
        });
    }

    events
}

/// Extract SSE events and parse each JSON `data` payload, skipping `[DONE]` sentinels.
#[must_use]
pub fn parse_sse_json_events(body: &[u8]) -> Vec<(Option<String>, serde_json::Value)> {
    extract_sse_events(body)
        .into_iter()
        .filter_map(|ev| {
            let trimmed = ev.data.trim();
            if trimmed.is_empty() || trimmed == "[DONE]" {
                return None;
            }
            serde_json::from_str::<serde_json::Value>(trimmed)
                .ok()
                .map(|json| (ev.event, json))
        })
        .collect()
}

pub(crate) fn maybe_decompress_body<'a>(
    headers: &HashMap<String, String>,
    body: &'a [u8],
) -> Cow<'a, [u8]> {
    let is_gzip = header_ci(headers, "content-encoding")
        .is_some_and(|enc| enc.to_ascii_lowercase().contains("gzip"));
    // The CONNECT proxy hands over bodies already decoded, with the headers they arrived with.
    if !is_gzip || !body.starts_with(&GZIP_MAGIC) {
        return Cow::Borrowed(body);
    }

    let decoder = GzDecoder::new(body);
    let mut limited = decoder.take(MAX_DECOMPRESSED_BYTES as u64);
    let mut out = Vec::new();
    match limited.read_to_end(&mut out) {
        Ok(_) if !out.is_empty() => Cow::Owned(out),
        _ => Cow::Borrowed(body),
    }
}

pub(crate) fn header_ci<'a>(headers: &'a HashMap<String, String>, name: &str) -> Option<&'a str> {
    if let Some(val) = headers.get(name) {
        return Some(val.as_str());
    }
    headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(name))
        .map(|(_, v)| v.as_str())
}

pub(crate) fn sanitize_headers(headers: &HashMap<String, String>) -> HashMap<String, String> {
    let mut out = HashMap::with_capacity(headers.len());
    for (k, v) in headers {
        let lower = k.to_ascii_lowercase();
        let redacted = matches!(
            lower.as_str(),
            "authorization"
                | "proxy-authorization"
                | "x-api-key"
                | "x-goog-api-key"
                | "cookie"
                | "set-cookie"
                | "x-amz-security-token"
        );
        out.insert(
            lower,
            if redacted {
                "[REDACTED]".to_owned()
            } else {
                v.clone()
            },
        );
    }
    out
}

pub(crate) fn extract_trace_context(headers: &HashMap<String, String>) -> (String, Option<String>) {
    if let Some(tp) = header_ci(headers, "traceparent") {
        let parts: Vec<&str> = tp.trim().split('-').collect();
        if parts.len() == 4 && parts[1].len() == 32 && parts[2].len() == 16 {
            return (parts[1].to_owned(), Some(parts[2].to_owned()));
        }
    }
    if let Some(tid) = header_ci(headers, "x-trace-id") {
        let trimmed = tid.trim();
        if !trimmed.is_empty() {
            return (trimmed.to_owned(), None);
        }
    }
    (Uuid::new_v4().simple().to_string(), None)
}

pub(crate) fn parse_timestamp_value(val: &serde_json::Value) -> Option<DateTime<Utc>> {
    match val {
        serde_json::Value::String(s) => parse_timestamp_str(s),
        serde_json::Value::Number(n) => {
            if let Some(secs) = n.as_i64() {
                timestamp_from_epoch_num(secs)
            } else {
                n.as_f64()
                    .and_then(|f| timestamp_from_epoch_num(f.trunc() as i64))
            }
        }
        _ => None,
    }
}

pub(crate) fn parse_timestamp_str(raw: &str) -> Option<DateTime<Utc>> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        return Some(dt.with_timezone(&Utc));
    }
    if let Ok(secs) = trimmed.parse::<i64>() {
        return timestamp_from_epoch_num(secs);
    }
    if let Ok(secs_f) = trimmed.parse::<f64>() {
        return timestamp_from_epoch_num(secs_f.trunc() as i64);
    }
    None
}

fn timestamp_from_epoch_num(num: i64) -> Option<DateTime<Utc>> {
    if num <= 0 {
        return None;
    }
    if num >= 1_000_000_000_000 {
        Utc.timestamp_millis_opt(num).single()
    } else {
        Utc.timestamp_opt(num, 0).single()
    }
}

pub(crate) fn duration_ms_between(started_at: DateTime<Utc>, ended_at: DateTime<Utc>) -> u64 {
    let ms = (ended_at - started_at).num_milliseconds();
    if ms < 0 { 0 } else { ms as u64 }
}

pub(crate) fn is_sse_response(headers: &HashMap<String, String>, body: &[u8]) -> bool {
    if header_ci(headers, "content-type")
        .is_some_and(|ct| ct.to_ascii_lowercase().contains("text/event-stream"))
    {
        return true;
    }
    let trimmed = String::from_utf8_lossy(body);
    let first = trimmed.trim_start();
    first.starts_with("event:") || first.starts_with("data:")
}

pub(crate) fn parse_json_or_null(body: &[u8]) -> serde_json::Value {
    if body.is_empty() {
        return serde_json::Value::Null;
    }
    serde_json::from_slice(body).unwrap_or(serde_json::Value::Null)
}

pub(crate) fn sse_events_to_json_array(
    events: Vec<(Option<String>, serde_json::Value)>,
) -> serde_json::Value {
    serde_json::Value::Array(events.into_iter().map(|(_, event)| event).collect())
}

pub(crate) fn strip_query(path: &str) -> &str {
    path.split('?').next().unwrap_or(path)
}

pub(crate) fn new_span_id() -> String {
    let hex = Uuid::new_v4().simple().to_string();
    hex.chars().take(16).collect()
}

pub(crate) struct SubscriptionTurnInput<'a> {
    pub provider: Provider,
    pub caller_name: &'a str,
    pub caller_host: &'a str,
    pub session_id: Option<String>,
    pub model: String,
    pub response_model: Option<String>,
    pub operation: &'a str,
    pub endpoint: &'a str,
    pub status_code: u16,
    pub usage: NormalizedUsage,
    pub request_headers: &'a HashMap<String, String>,
    pub response_headers: &'a HashMap<String, String>,
    pub request_body: serde_json::Value,
    pub response_body: serde_json::Value,
    pub started_at: DateTime<Utc>,
    pub ended_at: DateTime<Utc>,
}

pub(crate) fn build_subscription_turn(input: SubscriptionTurnInput<'_>) -> CapturedTurn {
    let (trace_id, parent_span_id) = extract_trace_context(input.request_headers);
    CapturedTurn {
        trace_id: trace_id.clone(),
        span_id: new_span_id(),
        parent_span_id: parent_span_id.clone(),
        billing_mode: BillingMode::Subscription,
        provider: input.provider,
        model: input.model,
        response_model: input.response_model,
        operation: input.operation.to_owned(),
        endpoint: input.endpoint.to_owned(),
        caller: CallerContext {
            virtual_key_id: None,
            caller: input.caller_name.to_owned(),
            workload: "subscription-cli".to_owned(),
            host: input.caller_host.to_owned(),
            session_id: input.session_id,
            launch_id: None,
            hc_terminal: None,
            agent_key: None,
            trace_id: Some(trace_id),
            parent_span_id,
            subject: None,
        },
        status_code: input.status_code,
        duration_ms: duration_ms_between(input.started_at, input.ended_at),
        usage: input.usage,
        ttft_ms: None,
        catalog_cost_usd: None,
        gross_catalog_cost_usd: None,
        complimentary_discount_usd: 0.0,
        cost_basis: None,
        cost_basis_model: None,
        fallback_count: 0,
        tier_rate_missing: false,
        request_headers: sanitize_headers(input.request_headers),
        response_headers: sanitize_headers(input.response_headers),
        request_body: input.request_body,
        response_body: input.response_body,
        started_at: input.started_at,
        ended_at: input.ended_at,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_sse_events_with_crlf_and_done() {
        let raw = b"event: message_start\r\ndata: {\"type\":\"message_start\"}\r\n\r\n: keepalive\r\n\r\ndata: {\"type\":\"message_delta\"}\r\n\r\ndata: [DONE]\r\n\r\n";
        let events = extract_sse_events(raw);
        assert_eq!(events.len(), 3);
        assert_eq!(events[0].event.as_deref(), Some("message_start"));
        assert_eq!(events[0].data, "{\"type\":\"message_start\"}");
        assert_eq!(events[1].event, None);
        assert_eq!(events[2].data, "[DONE]");

        let parsed = parse_sse_json_events(raw);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].1["type"], "message_start");
        assert_eq!(parsed[1].1["type"], "message_delta");
    }

    #[test]
    fn sanitizes_secret_headers() {
        let mut hdrs = HashMap::new();
        hdrs.insert("Authorization".to_owned(), "Bearer sk-secret".to_owned());
        hdrs.insert("X-Api-Key".to_owned(), "secret-key".to_owned());
        hdrs.insert("X-Claude-Code-Session-Id".to_owned(), "sess-123".to_owned());
        let clean = sanitize_headers(&hdrs);
        assert_eq!(
            clean.get("authorization").map(String::as_str),
            Some("[REDACTED]")
        );
        assert_eq!(
            clean.get("x-api-key").map(String::as_str),
            Some("[REDACTED]")
        );
        assert_eq!(
            clean.get("x-claude-code-session-id").map(String::as_str),
            Some("sess-123")
        );
    }
}
