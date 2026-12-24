use crate::parsers::{
    HttpExchange, ParsedExchange, SubscriptionTurnInput, WsDirection, WsExchange,
    build_subscription_turn, header_ci, is_sse_response, maybe_decompress_body, parse_json_or_null,
    parse_sse_json_events, parse_timestamp_value, sse_events_to_json_array, strip_query,
};
use crate::types::{NormalizedUsage, Provider, QuotaSnapshot, QuotaWindow};
use chrono::{DateTime, Utc};
use std::collections::HashMap;

const SOURCE_CLI: &str = "codex-cli";

#[must_use]
pub fn parse_ws(exchange: &WsExchange<'_>) -> ParsedExchange {
    let mut parsed = ParsedExchange::default();
    let path = strip_query(exchange.path);
    if !path.starts_with("/backend-api/codex/responses") {
        return parsed;
    }

    let mut request_model: Option<String> = None;
    let mut request_payload = serde_json::Value::Null;
    let mut completed_payload: Option<serde_json::Value> = None;
    let mut response_model: Option<String> = None;
    let mut usage = NormalizedUsage::default();
    let mut saw_completed = false;
    let mut turn_start = exchange.started_at;
    let mut turn_end = exchange.ended_at;

    let session_id = header_ci(exchange.handshake_headers, "thread-id")
        .or_else(|| header_ci(exchange.handshake_headers, "session-id"))
        .map(str::to_owned);

    for frame in exchange.frames {
        let Ok(json) = serde_json::from_str::<serde_json::Value>(frame.text) else {
            continue;
        };

        if frame.direction == WsDirection::ClientToServer {
            if let Some(m) = json.get("model").and_then(|v| v.as_str()) {
                request_model = Some(m.to_owned());
            }
            request_payload = json;
            turn_start = frame.timestamp;
            continue;
        }

        let event_type = json.get("type").and_then(|v| v.as_str()).unwrap_or("");
        match event_type {
            "codex.rate_limits" | "rate_limits.updated" => {
                if let Some(snapshot) =
                    parse_codex_rate_limits(&json, exchange.caller_host, frame.timestamp)
                {
                    parsed.quotas.push(snapshot);
                }
            }
            "response.completed" | "response.done" | "response.incomplete" | "response.failed" => {
                if let Some(resp) = json.get("response") {
                    if let Some(m) = resp.get("model").and_then(|v| v.as_str()) {
                        response_model = Some(m.to_owned());
                    }
                    if let Some(u) = resp.get("usage") {
                        usage = extract_responses_usage(u, resp);
                    }
                }
                completed_payload = Some(json);
                turn_end = frame.timestamp;
                saw_completed = true;
            }
            _ => {}
        }
    }

    if saw_completed {
        let model = request_model
            .or_else(|| response_model.clone())
            .unwrap_or_else(|| "unknown".to_owned());
        let empty_resp_headers = HashMap::new();
        parsed.turn = Some(build_subscription_turn(SubscriptionTurnInput {
            provider: Provider::Openai,
            caller_name: SOURCE_CLI,
            caller_host: exchange.caller_host,
            session_id,
            model,
            response_model,
            operation: "responses.ws",
            endpoint: path,
            status_code: 101,
            usage,
            request_headers: exchange.handshake_headers,
            response_headers: &empty_resp_headers,
            request_body: request_payload,
            response_body: completed_payload.unwrap_or(serde_json::Value::Null),
            started_at: turn_start,
            ended_at: turn_end,
        }));
    }

    parsed
}

#[must_use]
pub fn parse_http(exchange: &HttpExchange<'_>) -> ParsedExchange {
    let mut parsed = ParsedExchange::default();
    let path = strip_query(exchange.path);
    if !exchange.method.eq_ignore_ascii_case("POST")
        || !path.starts_with("/backend-api/codex/responses")
    {
        return parsed;
    }

    let req_bytes = maybe_decompress_body(exchange.request_headers, exchange.request_body);
    let req_json = parse_json_or_null(&req_bytes);
    let req_model = req_json
        .get("model")
        .and_then(|v| v.as_str())
        .map(str::to_owned);

    let resp_bytes = maybe_decompress_body(exchange.response_headers, exchange.response_body);
    let mut response_model: Option<String> = None;
    let mut usage = NormalizedUsage::default();

    let resp_json = if is_sse_response(exchange.response_headers, &resp_bytes) {
        let events = parse_sse_json_events(&resp_bytes);
        for (ev_name, payload) in &events {
            let kind = payload
                .get("type")
                .and_then(|v| v.as_str())
                .or(ev_name.as_deref());
            match kind {
                Some("codex.rate_limits" | "rate_limits.updated") => {
                    if let Some(q) =
                        parse_codex_rate_limits(payload, exchange.caller_host, exchange.ended_at)
                    {
                        parsed.quotas.push(q);
                    }
                }
                Some(
                    "response.completed"
                    | "response.done"
                    | "response.incomplete"
                    | "response.failed",
                ) => {
                    if let Some(resp) = payload.get("response") {
                        if let Some(m) = resp.get("model").and_then(|v| v.as_str()) {
                            response_model = Some(m.to_owned());
                        }
                        if let Some(u) = resp.get("usage") {
                            usage = extract_responses_usage(u, resp);
                        }
                    }
                }
                _ => {}
            }
        }
        sse_events_to_json_array(&events)
    } else {
        let json = parse_json_or_null(&resp_bytes);
        if let Some(m) = json.get("model").and_then(|v| v.as_str()) {
            response_model = Some(m.to_owned());
        }
        if let Some(u) = json.get("usage") {
            usage = extract_responses_usage(u, &json);
        }
        json
    };

    let session_id = header_ci(exchange.request_headers, "thread-id")
        .or_else(|| header_ci(exchange.request_headers, "session-id"))
        .map(str::to_owned);

    let model = req_model
        .or_else(|| response_model.clone())
        .unwrap_or_else(|| "unknown".to_owned());

    parsed.turn = Some(build_subscription_turn(SubscriptionTurnInput {
        provider: Provider::Openai,
        caller_name: SOURCE_CLI,
        caller_host: exchange.caller_host,
        session_id,
        model,
        response_model,
        operation: "responses",
        endpoint: path,
        status_code: exchange.status_code,
        usage,
        request_headers: exchange.request_headers,
        response_headers: exchange.response_headers,
        request_body: req_json,
        response_body: resp_json,
        started_at: exchange.started_at,
        ended_at: exchange.ended_at,
    }));

    parsed
}

pub(crate) fn extract_responses_usage(
    u: &serde_json::Value,
    response_obj: &serde_json::Value,
) -> NormalizedUsage {
    let input_tokens = u.get("input_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
    let output_tokens = u.get("output_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
    let total_tokens = u
        .get("total_tokens")
        .and_then(|v| v.as_u64())
        .unwrap_or(input_tokens + output_tokens);

    let in_details = u.get("input_tokens_details");
    let cached_input_tokens = in_details
        .and_then(|d| d.get("cached_tokens"))
        .or_else(|| u.get("cached_tokens"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);

    let explicit_cache_write = in_details
        .and_then(|d| d.get("cache_write_tokens"))
        .or_else(|| u.get("cache_write_tokens"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let ttl_30m = in_details
        .and_then(|d| d.get("ttl_30m_tokens"))
        .or_else(|| u.get("ttl_30m_tokens"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let ttl_12h = in_details
        .and_then(|d| d.get("ttl_12h_tokens"))
        .or_else(|| u.get("ttl_12h_tokens"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let cache_write_tokens = explicit_cache_write.max(ttl_30m + ttl_12h);

    let out_details = u.get("output_tokens_details");
    let reasoning_tokens = out_details
        .and_then(|d| d.get("reasoning_tokens"))
        .or_else(|| u.get("reasoning_tokens"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);

    let service_tier = response_obj
        .get("service_tier")
        .or_else(|| u.get("service_tier"))
        .and_then(|v| v.as_str())
        .map(str::to_owned);

    NormalizedUsage {
        input_tokens,
        cached_input_tokens,
        cache_read_tokens: 0,
        cache_write_tokens,
        cache_write_5m_tokens: 0,
        cache_write_1h_tokens: 0,
        output_tokens,
        reasoning_tokens,
        total_tokens,
        service_tier,
        web_search_requests: 0,
        provider_reported_cost_usd: None,
        ..NormalizedUsage::default()
    }
}

fn parse_codex_rate_limits(
    payload: &serde_json::Value,
    caller_host: &str,
    captured_at: DateTime<Utc>,
) -> Option<QuotaSnapshot> {
    let rl = payload.get("rate_limits").unwrap_or(payload);
    let plan_tier = rl
        .get("plan_type")
        .or_else(|| payload.get("plan_type"))
        .and_then(|v| v.as_str())
        .map(str::to_owned);

    let credits_obj = rl.get("credits").or_else(|| payload.get("credits"));
    let credits_balance = credits_obj.and_then(|c| {
        c.get("balance").and_then(|b| match b {
            serde_json::Value::String(s) => Some(s.clone()),
            serde_json::Value::Number(n) => Some(n.to_string()),
            _ => None,
        })
    });

    let mut windows = Vec::new();
    if let Some(primary) = rl.get("primary")
        && let Some(w) = parse_codex_window("primary", primary)
    {
        windows.push(w);
    }
    if let Some(secondary) = rl.get("secondary")
        && let Some(w) = parse_codex_window("secondary", secondary)
    {
        windows.push(w);
    }

    if windows.is_empty() && plan_tier.is_none() && credits_balance.is_none() {
        return None;
    }

    Some(QuotaSnapshot {
        provider: Provider::Openai.into(),
        account_key: "default".to_owned(),
        source_cli: SOURCE_CLI.to_owned(),
        host: caller_host.to_owned(),
        plan_tier,
        credits_balance,
        windows,
        captured_at,
    })
}

fn parse_codex_window(window_id: &str, obj: &serde_json::Value) -> Option<QuotaWindow> {
    let used_percent = obj.get("used_percent").and_then(|v| v.as_f64())?;
    let window_minutes = obj.get("window_minutes").and_then(|v| v.as_u64());
    let (window_label, window_kind) = match window_minutes {
        Some(300) => ("5h window".to_owned(), "5h".to_owned()),
        Some(10080) => ("7d window".to_owned(), "weekly".to_owned()),
        Some(m) if m <= 360 => (format!("{m}m window"), "5h".to_owned()),
        Some(m) if m >= 1440 => (format!("{m}m window"), "weekly".to_owned()),
        Some(m) => (format!("{m}m window"), format!("{m}m")),
        None => (format!("{window_id} window"), window_id.to_owned()),
    };

    let resets_at = obj
        .get("reset_at")
        .or_else(|| obj.get("resets_at"))
        .and_then(parse_timestamp_value);

    Some(QuotaWindow {
        window_id: window_id.to_owned(),
        window_label,
        window_kind,
        used_percent: used_percent.clamp(0.0, 100.0),
        resets_at,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parsers::{WsFrame, parse_ws_exchange};

    #[test]
    fn parses_codex_ws_rate_limits_and_response_completed() -> Result<(), Box<dyn std::error::Error>>
    {
        let mut headers = HashMap::new();
        headers.insert("thread-id".to_owned(), "thr_01JXYZ".to_owned());
        headers.insert("session-id".to_owned(), "sess_codex_99".to_owned());

        let t0 = Utc::now();
        let client_req = r#"{"type":"response.create","model":"gpt-5.3-codex","input":[{"role":"user","content":"refactor proxy"}]}"#;
        let rate_limits_frame = r#"{"type":"codex.rate_limits","rate_limits":{"plan_type":"pro","primary":{"used_percent":14.5,"window_minutes":300,"reset_at":1765872000},"secondary":{"used_percent":38.2,"window_minutes":10080,"reset_at":1766476800},"credits":{"has_credits":true,"balance":"19.75"}}}"#;
        let completed_frame = r#"{"type":"response.completed","response":{"id":"resp_codex_1","model":"gpt-5.3-codex-20260101","service_tier":"priority","usage":{"input_tokens":4000,"input_tokens_details":{"cached_tokens":2500,"cache_write_tokens":500,"ttl_30m_tokens":300,"ttl_12h_tokens":200},"output_tokens":800,"output_tokens_details":{"reasoning_tokens":220},"total_tokens":4800}}}"#;

        let frames = [
            WsFrame {
                direction: WsDirection::ClientToServer,
                text: client_req,
                timestamp: t0,
            },
            WsFrame {
                direction: WsDirection::ServerToClient,
                text: rate_limits_frame,
                timestamp: t0 + chrono::Duration::milliseconds(50),
            },
            WsFrame {
                direction: WsDirection::ServerToClient,
                text: completed_frame,
                timestamp: t0 + chrono::Duration::milliseconds(600),
            },
        ];

        let ex = WsExchange {
            host: "chatgpt.com",
            path: "/backend-api/codex/responses",
            handshake_headers: &headers,
            frames: &frames,
            caller_host: "desktop",
            started_at: t0,
            ended_at: t0 + chrono::Duration::milliseconds(600),
        };

        let parsed = parse_ws_exchange(&ex);
        let turn = parsed.turn.ok_or("expected codex turn")?;
        assert_eq!(turn.provider, Provider::Openai);
        assert_eq!(turn.model, "gpt-5.3-codex");
        assert_eq!(
            turn.response_model.as_deref(),
            Some("gpt-5.3-codex-20260101")
        );
        assert_eq!(turn.caller.session_id.as_deref(), Some("thr_01JXYZ"));
        assert_eq!(turn.usage.input_tokens, 4000);
        assert_eq!(turn.usage.cached_input_tokens, 2500);
        assert_eq!(turn.usage.cache_write_tokens, 500);
        assert_eq!(turn.usage.output_tokens, 800);
        assert_eq!(turn.usage.reasoning_tokens, 220);
        assert_eq!(turn.usage.total_tokens, 4800);
        assert_eq!(turn.usage.service_tier.as_deref(), Some("priority"));

        assert_eq!(parsed.quotas.len(), 1);
        let quota = &parsed.quotas[0];
        assert_eq!(quota.provider, Provider::Openai.into());
        assert_eq!(quota.plan_tier.as_deref(), Some("pro"));
        assert_eq!(quota.credits_balance.as_deref(), Some("19.75"));
        assert_eq!(quota.windows.len(), 2);
        assert_eq!(quota.windows[0].window_kind, "5h");
        assert!((quota.windows[0].used_percent - 14.5).abs() < 1e-6);
        assert_eq!(quota.windows[1].window_kind, "weekly");
        assert!((quota.windows[1].used_percent - 38.2).abs() < 1e-6);
        Ok(())
    }
}
