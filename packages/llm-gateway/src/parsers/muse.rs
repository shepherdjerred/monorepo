use crate::parsers::{
    HttpExchange, ParsedExchange, SubscriptionTurnInput, build_subscription_turn,
    codex::extract_responses_usage, header_ci, is_sse_response, maybe_decompress_body,
    parse_json_or_null, parse_sse_json_events, parse_timestamp_value, sse_events_to_json_array,
    strip_query,
};
use crate::types::{NormalizedUsage, Provider, QuotaSnapshot, QuotaWindow};
use chrono::{DateTime, Utc};

const SOURCE_CLI: &str = "muse-code";

#[must_use]
pub fn parse_http(exchange: &HttpExchange<'_>) -> ParsedExchange {
    let mut parsed = ParsedExchange::default();
    let path = strip_query(exchange.path);

    if exchange.method.eq_ignore_ascii_case("POST") && path == "/muse-code/key" {
        let resp_bytes = maybe_decompress_body(exchange.response_headers, exchange.response_body);
        let json = parse_json_or_null(&resp_bytes);
        if let Some(q) = parse_muse_key_response(&json, exchange.caller_host, exchange.ended_at) {
            parsed.quotas.push(q);
        }
        return parsed;
    }

    if exchange.method.eq_ignore_ascii_case("POST") && path == "/v1/responses" {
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
                    Some("response.completed" | "response.done") => {
                        if let Some(resp) = payload.get("response") {
                            if let Some(m) = resp.get("model").and_then(|v| v.as_str()) {
                                response_model = Some(m.to_owned());
                            }
                            if let Some(u) = resp.get("usage") {
                                usage = extract_responses_usage(u, resp);
                            }
                        }
                    }
                    Some("response.subscription_usage") => {
                        if let Some(q) = parse_subscription_usage_event(
                            payload,
                            exchange.caller_host,
                            exchange.ended_at,
                        ) {
                            parsed.quotas.push(q);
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

        let session_id = header_ci(exchange.request_headers, "x-tbh-session-id")
            .or_else(|| header_ci(exchange.request_headers, "x-meta-ai-gateway-session-id"))
            .map(str::to_owned);

        let model = req_model
            .or_else(|| response_model.clone())
            .unwrap_or_else(|| "unknown".to_owned());

        parsed.turn = Some(build_subscription_turn(SubscriptionTurnInput {
            provider: Provider::Meta,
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
    }

    parsed
}

fn parse_subscription_usage_event(
    payload: &serde_json::Value,
    caller_host: &str,
    captured_at: DateTime<Utc>,
) -> Option<QuotaSnapshot> {
    let root = payload.get("subscription_usage").unwrap_or(payload);
    let plan_tier = root
        .get("tier")
        .or_else(|| root.get("subs_tier_name"))
        .and_then(|v| v.as_str())
        .map(str::to_owned);

    let windows = extract_muse_windows(root);
    if windows.is_empty() && plan_tier.is_none() {
        return None;
    }

    Some(QuotaSnapshot {
        provider: Provider::Meta.into(),
        account_key: "default".to_owned(),
        source_cli: SOURCE_CLI.to_owned(),
        host: caller_host.to_owned(),
        plan_tier,
        credits_balance: None,
        windows,
        captured_at,
    })
}

fn parse_muse_key_response(
    json: &serde_json::Value,
    caller_host: &str,
    captured_at: DateTime<Utc>,
) -> Option<QuotaSnapshot> {
    let plan_tier = json
        .get("subs_tier_name")
        .or_else(|| json.get("tier"))
        .and_then(|v| v.as_str())
        .map(str::to_owned);

    let windows = json
        .get("subs_usage")
        .map(extract_muse_windows)
        .unwrap_or_default();

    if windows.is_empty() && plan_tier.is_none() {
        return None;
    }

    Some(QuotaSnapshot {
        provider: Provider::Meta.into(),
        account_key: "default".to_owned(),
        source_cli: SOURCE_CLI.to_owned(),
        host: caller_host.to_owned(),
        plan_tier,
        credits_balance: None,
        windows,
        captured_at,
    })
}

fn extract_muse_windows(usage_obj: &serde_json::Value) -> Vec<QuotaWindow> {
    let mut windows = Vec::new();
    if let Some(win) = usage_obj.get("window")
        && let Some(used_percent) = win.get("used_percent").and_then(|v| v.as_f64())
    {
        let mins = win.get("window_duration_mins").and_then(|v| v.as_u64());
        let (window_id, window_label) = match mins {
            Some(m) => (format!("{m}m"), format!("{m}m window")),
            None => ("window".to_owned(), "rolling window".to_owned()),
        };
        let resets_at = win.get("resets_at").and_then(parse_timestamp_value);
        windows.push(QuotaWindow {
            window_id,
            window_label,
            window_kind: "5h".to_owned(),
            used_percent: used_percent.clamp(0.0, 100.0),
            resets_at,
        });
    }
    if let Some(weekly) = usage_obj.get("weekly")
        && let Some(used_percent) = weekly.get("used_percent").and_then(|v| v.as_f64())
    {
        let resets_at = weekly.get("resets_at").and_then(parse_timestamp_value);
        windows.push(QuotaWindow {
            window_id: "weekly".to_owned(),
            window_label: "weekly window".to_owned(),
            window_kind: "weekly".to_owned(),
            used_percent: used_percent.clamp(0.0, 100.0),
            resets_at,
        });
    }
    windows
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parsers::parse_http_exchange;
    use std::collections::HashMap;

    #[test]
    fn parses_muse_responses_sse_and_subscription_usage() -> Result<(), Box<dyn std::error::Error>>
    {
        let mut req_headers = HashMap::new();
        req_headers.insert("x-tbh-session-id".to_owned(), "tbh-sess-1".to_owned());
        req_headers.insert(
            "x-meta-ai-gateway-session-id".to_owned(),
            "meta-gw-2".to_owned(),
        );
        req_headers.insert(
            "traceparent".to_owned(),
            "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01".to_owned(),
        );

        let mut resp_headers = HashMap::new();
        resp_headers.insert("content-type".to_owned(), "text/event-stream".to_owned());

        let req_body = br#"{"model":"muse-1","stream":true,"input":"hello"}"#;
        let sse_body = concat!(
            "event: response.completed\n",
            "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_meta_1\",\"model\":\"muse-1-preview\",\"usage\":{\"input_tokens\":1800,\"input_tokens_details\":{\"cached_tokens\":600},\"output_tokens\":350,\"output_tokens_details\":{\"reasoning_tokens\":90},\"total_tokens\":2150}}}\n\n",
            "event: response.subscription_usage\n",
            "data: {\"type\":\"response.subscription_usage\",\"tier\":\"Meta AI Pro\",\"window\":{\"used_percent\":22.5,\"window_duration_mins\":300,\"resets_at\":\"2026-12-16T12:00:00Z\"},\"weekly\":{\"used_percent\":41.0,\"resets_at\":\"2026-12-23T00:00:00Z\"}}\n\n"
        );

        let t0 = Utc::now();
        let ex = HttpExchange {
            host: "api.meta.ai",
            method: "POST",
            path: "/v1/responses",
            status_code: 200,
            request_headers: &req_headers,
            response_headers: &resp_headers,
            request_body: req_body,
            response_body: sse_body.as_bytes(),
            caller_host: "karpathy",
            started_at: t0,
            ended_at: t0 + chrono::Duration::milliseconds(280),
        };

        let parsed = parse_http_exchange(&ex);
        let turn = parsed.turn.ok_or("expected muse turn")?;
        assert_eq!(turn.provider, Provider::Meta);
        assert_eq!(turn.model, "muse-1");
        assert_eq!(turn.response_model.as_deref(), Some("muse-1-preview"));
        assert_eq!(turn.caller.session_id.as_deref(), Some("tbh-sess-1"));
        assert_eq!(turn.trace_id, "4bf92f3577b34da6a3ce929d0e0e4736");
        assert_eq!(turn.parent_span_id.as_deref(), Some("00f067aa0ba902b7"));
        assert_eq!(turn.usage.input_tokens, 1800);
        assert_eq!(turn.usage.cached_input_tokens, 600);
        assert_eq!(turn.usage.output_tokens, 350);
        assert_eq!(turn.usage.reasoning_tokens, 90);
        assert_eq!(turn.usage.total_tokens, 2150);

        assert_eq!(parsed.quotas.len(), 1);
        let q = &parsed.quotas[0];
        assert_eq!(q.plan_tier.as_deref(), Some("Meta AI Pro"));
        assert_eq!(q.windows.len(), 2);
        assert_eq!(q.windows[0].window_id, "300m");
        assert!((q.windows[0].used_percent - 22.5).abs() < 1e-6);
        assert_eq!(q.windows[1].window_id, "weekly");
        assert!((q.windows[1].used_percent - 41.0).abs() < 1e-6);
        Ok(())
    }

    #[test]
    fn parses_muse_code_key_quota() -> Result<(), Box<dyn std::error::Error>> {
        let headers = HashMap::new();
        let t0 = Utc::now();
        let body = br#"{"subs_tier_name":"Meta AI Max","subs_usage":{"window":{"used_percent":12.0,"window_duration_mins":300,"resets_at":1765872000},"weekly":{"used_percent":55.5,"resets_at":1766476800}}}"#;

        let ex = HttpExchange {
            host: "api.meta.ai",
            method: "POST",
            path: "/muse-code/key",
            status_code: 200,
            request_headers: &headers,
            response_headers: &headers,
            request_body: b"{}",
            response_body: body,
            caller_host: "macbook",
            started_at: t0,
            ended_at: t0,
        };

        let parsed = parse_http_exchange(&ex);
        assert!(parsed.turn.is_none());
        assert_eq!(parsed.quotas.len(), 1);
        assert_eq!(parsed.quotas[0].plan_tier.as_deref(), Some("Meta AI Max"));
        assert_eq!(parsed.quotas[0].windows.len(), 2);
        assert!((parsed.quotas[0].windows[0].used_percent - 12.0).abs() < 1e-6);
        assert!((parsed.quotas[0].windows[1].used_percent - 55.5).abs() < 1e-6);
        Ok(())
    }
}
