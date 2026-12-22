use crate::parsers::{
    HttpExchange, ParsedExchange, SubscriptionTurnInput, build_subscription_turn, header_ci,
    is_sse_response, maybe_decompress_body, parse_json_or_null, parse_sse_json_events,
    parse_timestamp_str, sse_events_to_json_array, strip_query,
};
use crate::types::{NormalizedUsage, Provider, QuotaSnapshot, QuotaWindow};
use chrono::Utc;
use std::collections::{HashMap, HashSet};

const SOURCE_CLI: &str = "claude-code";

#[must_use]
pub fn parse_http(exchange: &HttpExchange<'_>) -> ParsedExchange {
    let mut parsed = ParsedExchange::default();
    let path = strip_query(exchange.path);

    if let Some(quota) = parse_unified_ratelimit_headers(
        exchange.response_headers,
        exchange.caller_host,
        exchange.ended_at,
    ) {
        parsed.quotas.push(quota);
    }

    if exchange.method.eq_ignore_ascii_case("POST") && path == "/v1/messages" {
        let req_body_bytes = maybe_decompress_body(exchange.request_headers, exchange.request_body);
        let req_json = parse_json_or_null(&req_body_bytes);
        let req_model = req_json
            .get("model")
            .and_then(|v| v.as_str())
            .unwrap_or("unknown")
            .to_owned();

        let resp_body_bytes =
            maybe_decompress_body(exchange.response_headers, exchange.response_body);

        let (response_model, usage, resp_json) =
            if is_sse_response(exchange.response_headers, &resp_body_bytes) {
                let events = parse_sse_json_events(&resp_body_bytes);
                let (model, usage) = extract_sse_usage(&events);
                (model, usage, sse_events_to_json_array(&events))
            } else {
                let json = parse_json_or_null(&resp_body_bytes);
                let model = json
                    .get("model")
                    .and_then(|v| v.as_str())
                    .map(str::to_owned);
                let mut usage = NormalizedUsage::default();
                if let Some(u) = json.get("usage") {
                    merge_anthropic_usage(&mut usage, u);
                }
                finalize_total_tokens(&mut usage);
                (model, usage, json)
            };

        let session_id = header_ci(exchange.request_headers, "x-claude-code-session-id")
            .or_else(|| header_ci(exchange.request_headers, "x-session-id"))
            .map(str::to_owned);

        let model = if req_model != "unknown" {
            req_model
        } else {
            response_model
                .clone()
                .unwrap_or_else(|| "unknown".to_owned())
        };

        parsed.turn = Some(build_subscription_turn(SubscriptionTurnInput {
            provider: Provider::Anthropic,
            caller_name: SOURCE_CLI,
            caller_host: exchange.caller_host,
            session_id,
            model,
            response_model,
            operation: "messages",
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
    }

    parsed
}

fn extract_sse_usage(
    events: &[(Option<String>, serde_json::Value)],
) -> (Option<String>, NormalizedUsage) {
    let mut response_model: Option<String> = None;
    let mut usage = NormalizedUsage::default();

    for (ev_name, payload) in events {
        let kind = payload
            .get("type")
            .and_then(|v| v.as_str())
            .or(ev_name.as_deref());

        match kind {
            Some("message_start") => {
                if let Some(msg) = payload.get("message") {
                    if let Some(m) = msg.get("model").and_then(|v| v.as_str()) {
                        response_model = Some(m.to_owned());
                    }
                    if let Some(u) = msg.get("usage") {
                        merge_anthropic_usage(&mut usage, u);
                    }
                }
            }
            Some("message_delta") => {
                if let Some(u) = payload.get("usage") {
                    merge_anthropic_usage(&mut usage, u);
                }
            }
            _ => {}
        }
    }

    finalize_total_tokens(&mut usage);
    (response_model, usage)
}

fn merge_anthropic_usage(usage: &mut NormalizedUsage, u: &serde_json::Value) {
    if let Some(v) = u.get("input_tokens").and_then(|v| v.as_u64()) {
        usage.input_tokens = v;
    }
    if let Some(v) = u.get("cache_read_input_tokens").and_then(|v| v.as_u64()) {
        usage.cache_read_tokens = v;
    }
    if let Some(v) = u
        .get("cache_creation_input_tokens")
        .and_then(|v| v.as_u64())
    {
        usage.cache_write_tokens = v;
    }
    if let Some(cc) = u.get("cache_creation") {
        if let Some(v) = cc.get("ephemeral_5m_input_tokens").and_then(|v| v.as_u64()) {
            usage.cache_write_5m_tokens = v;
        }
        if let Some(v) = cc.get("ephemeral_1h_input_tokens").and_then(|v| v.as_u64()) {
            usage.cache_write_1h_tokens = v;
        }
    }
    if let Some(v) = u.get("output_tokens").and_then(|v| v.as_u64()) {
        usage.output_tokens = v;
    }
    if let Some(tier) = u.get("service_tier").and_then(|v| v.as_str()) {
        usage.service_tier = Some(tier.to_owned());
    }
    if let Some(ws) = u
        .get("server_tool_use")
        .and_then(|s| s.get("web_search_requests"))
        .and_then(|v| v.as_u64())
    {
        usage.web_search_requests = ws;
    }
}

fn finalize_total_tokens(usage: &mut NormalizedUsage) {
    usage.total_tokens = usage.input_tokens
        + usage.cache_read_tokens
        + usage.cache_write_tokens
        + usage.output_tokens;
}

fn parse_unified_ratelimit_headers(
    headers: &HashMap<String, String>,
    caller_host: &str,
    captured_at: chrono::DateTime<Utc>,
) -> Option<QuotaSnapshot> {
    let mut windows = Vec::new();
    let mut seen_ids = HashSet::new();

    for (scope_token, window_id, window_label, window_kind) in [
        ("5h", "5h", "5h window", "5h"),
        ("7d", "7d", "7d window", "weekly"),
    ] {
        if let Some(w) =
            read_scope_window(headers, scope_token, window_id, window_label, window_kind)
        {
            seen_ids.insert(w.window_id.clone());
            windows.push(w);
        }
    }

    if let Some(scopes_raw) = header_ci(headers, "anthropic-ratelimit-unified-usage-scopes") {
        for raw_scope in scopes_raw.split(',') {
            let scope = raw_scope.trim();
            if scope.is_empty() {
                continue;
            }
            let (norm_id, label, kind) = normalize_scope_meta(scope);
            if seen_ids.contains(&norm_id) {
                continue;
            }
            if let Some(w) = read_scope_window(headers, scope, &norm_id, &label, &kind) {
                seen_ids.insert(w.window_id.clone());
                windows.push(w);
            }
        }
    }

    if windows.is_empty() {
        return None;
    }

    let plan_tier = header_ci(headers, "anthropic-ratelimit-unified-rate-limit-type")
        .or_else(|| header_ci(headers, "anthropic-ratelimit-unified-representative-claim"))
        .map(str::to_owned);

    Some(QuotaSnapshot {
        provider: Provider::Anthropic.into(),
        account_key: "default".to_owned(),
        source_cli: SOURCE_CLI.to_owned(),
        host: caller_host.to_owned(),
        plan_tier,
        credits_balance: None,
        windows,
        captured_at,
    })
}

fn read_scope_window(
    headers: &HashMap<String, String>,
    header_scope: &str,
    window_id: &str,
    window_label: &str,
    window_kind: &str,
) -> Option<QuotaWindow> {
    let util_header = format!("anthropic-ratelimit-unified-{header_scope}-utilization");
    let reset_header = format!("anthropic-ratelimit-unified-{header_scope}-reset");
    let util_raw = header_ci(headers, &util_header)?;
    let util = util_raw.trim().parse::<f64>().ok()?;
    let used_percent = (util * 100.0).clamp(0.0, 100.0);
    let resets_at = header_ci(headers, &reset_header).and_then(parse_timestamp_str);

    Some(QuotaWindow {
        window_id: window_id.to_owned(),
        window_label: window_label.to_owned(),
        window_kind: window_kind.to_owned(),
        used_percent,
        resets_at,
    })
}

fn normalize_scope_meta(scope: &str) -> (String, String, String) {
    match scope.to_ascii_lowercase().as_str() {
        "5h" | "five_hour" => ("5h".to_owned(), "5h window".to_owned(), "5h".to_owned()),
        "7d" | "seven_day" => ("7d".to_owned(), "7d window".to_owned(), "weekly".to_owned()),
        other => (
            other.to_owned(),
            format!("{other} window"),
            other.to_owned(),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parsers::parse_http_exchange;

    #[test]
    fn parses_claude_messages_sse_and_unified_headers_on_200()
    -> Result<(), Box<dyn std::error::Error>> {
        let mut req_headers = HashMap::new();
        req_headers.insert(
            "x-claude-code-session-id".to_owned(),
            "cc-sess-abc123".to_owned(),
        );
        req_headers.insert(
            "authorization".to_owned(),
            "Bearer sk-ant-oat-secret".to_owned(),
        );

        let mut resp_headers = HashMap::new();
        resp_headers.insert("content-type".to_owned(), "text/event-stream".to_owned());
        resp_headers.insert(
            "anthropic-ratelimit-unified-5h-utilization".to_owned(),
            "0.34".to_owned(),
        );
        resp_headers.insert(
            "anthropic-ratelimit-unified-5h-reset".to_owned(),
            "1765872000".to_owned(),
        );
        resp_headers.insert(
            "anthropic-ratelimit-unified-7d-utilization".to_owned(),
            "0.12".to_owned(),
        );
        resp_headers.insert(
            "anthropic-ratelimit-unified-7d-reset".to_owned(),
            "1766476800".to_owned(),
        );
        resp_headers.insert(
            "anthropic-ratelimit-unified-usage-scopes".to_owned(),
            "5h,7d,7d_sonnet".to_owned(),
        );
        resp_headers.insert(
            "anthropic-ratelimit-unified-7d_sonnet-utilization".to_owned(),
            "0.08".to_owned(),
        );
        resp_headers.insert(
            "anthropic-ratelimit-unified-7d_sonnet-reset".to_owned(),
            "1766476800".to_owned(),
        );

        let req_body = br#"{"model":"claude-sonnet-4-5","max_tokens":1024,"stream":true,"messages":[{"role":"user","content":"hi"}]}"#;
        let sse_body = concat!(
            "event: message_start\n",
            "data: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_01\",\"model\":\"claude-sonnet-4-5-20250929\",\"usage\":{\"input_tokens\":120,\"cache_creation_input_tokens\":400,\"cache_read_input_tokens\":2000,\"output_tokens\":1,\"cache_creation\":{\"ephemeral_5m_input_tokens\":400,\"ephemeral_1h_input_tokens\":0},\"service_tier\":\"standard\"}}}\n\n",
            "event: content_block_delta\n",
            "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"Hello!\"}}\n\n",
            "event: message_delta\n",
            "data: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":85,\"server_tool_use\":{\"web_search_requests\":1}}}\n\n",
            "event: message_stop\n",
            "data: {\"type\":\"message_stop\"}\n\n"
        );

        let t0 = Utc::now();
        let ex = HttpExchange {
            host: "api.anthropic.com",
            method: "POST",
            path: "/v1/messages?beta=true",
            status_code: 200,
            request_headers: &req_headers,
            response_headers: &resp_headers,
            request_body: req_body,
            response_body: sse_body.as_bytes(),
            caller_host: "macbook",
            started_at: t0,
            ended_at: t0 + chrono::Duration::milliseconds(420),
        };

        let parsed = parse_http_exchange(&ex);
        let turn = parsed.turn.ok_or("expected turn")?;
        assert_eq!(turn.provider, Provider::Anthropic);
        assert_eq!(turn.model, "claude-sonnet-4-5");
        assert_eq!(
            turn.response_model.as_deref(),
            Some("claude-sonnet-4-5-20250929")
        );
        assert_eq!(turn.caller.session_id.as_deref(), Some("cc-sess-abc123"));
        assert_eq!(turn.caller.host, "macbook");
        assert_eq!(turn.usage.input_tokens, 120);
        assert_eq!(turn.usage.cache_write_tokens, 400);
        assert_eq!(turn.usage.cache_write_5m_tokens, 400);
        assert_eq!(turn.usage.cache_read_tokens, 2000);
        assert_eq!(turn.usage.output_tokens, 85);
        assert_eq!(turn.usage.web_search_requests, 1);
        assert_eq!(turn.usage.total_tokens, 2605);
        assert_eq!(
            turn.request_headers
                .get("authorization")
                .map(String::as_str),
            Some("[REDACTED]")
        );

        assert_eq!(parsed.quotas.len(), 1);
        let quota = &parsed.quotas[0];
        assert_eq!(quota.provider, Provider::Anthropic.into());
        assert_eq!(quota.source_cli, "claude-code");
        assert_eq!(quota.windows.len(), 3);
        assert!((quota.windows[0].used_percent - 34.0).abs() < 1e-6);
        assert!((quota.windows[1].used_percent - 12.0).abs() < 1e-6);
        assert_eq!(quota.windows[2].window_id, "7d_sonnet");
        assert!((quota.windows[2].used_percent - 8.0).abs() < 1e-6);
        Ok(())
    }

    #[test]
    fn parses_claude_429_rate_limit_headers_and_turn() -> Result<(), Box<dyn std::error::Error>> {
        let mut req_headers = HashMap::new();
        req_headers.insert(
            "X-Claude-Code-Session-Id".to_owned(),
            "cc-sess-429".to_owned(),
        );

        let mut resp_headers = HashMap::new();
        resp_headers.insert("content-type".to_owned(), "application/json".to_owned());
        resp_headers.insert(
            "anthropic-ratelimit-unified-5h-utilization".to_owned(),
            "1.0".to_owned(),
        );
        resp_headers.insert(
            "anthropic-ratelimit-unified-5h-reset".to_owned(),
            "1765875600".to_owned(),
        );
        resp_headers.insert(
            "anthropic-ratelimit-unified-7d-utilization".to_owned(),
            "0.65".to_owned(),
        );
        resp_headers.insert(
            "anthropic-ratelimit-unified-7d-reset".to_owned(),
            "1766476800".to_owned(),
        );

        let req_body = br#"{"model":"claude-opus-4-1","stream":true}"#;
        let resp_body = br#"{"type":"error","error":{"type":"rate_limit_error","message":"Rate limit exceeded"}}"#;

        let t0 = Utc::now();
        let ex = HttpExchange {
            host: "api.anthropic.com",
            method: "POST",
            path: "/v1/messages",
            status_code: 429,
            request_headers: &req_headers,
            response_headers: &resp_headers,
            request_body: req_body,
            response_body: resp_body,
            caller_host: "karpathy",
            started_at: t0,
            ended_at: t0 + chrono::Duration::milliseconds(55),
        };

        let parsed = parse_http_exchange(&ex);
        let turn = parsed.turn.ok_or("expected 429 turn")?;
        assert_eq!(turn.status_code, 429);
        assert_eq!(turn.model, "claude-opus-4-1");
        assert_eq!(parsed.quotas.len(), 1);
        assert!((parsed.quotas[0].windows[0].used_percent - 100.0).abs() < 1e-6);
        assert!((parsed.quotas[0].windows[1].used_percent - 65.0).abs() < 1e-6);
        Ok(())
    }
}
