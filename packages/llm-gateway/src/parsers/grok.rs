use crate::parsers::{
    HttpExchange, ParsedExchange, SubscriptionTurnInput, build_subscription_turn,
    codex::extract_responses_usage, header_ci, is_sse_response, maybe_decompress_body,
    parse_json_or_null, parse_sse_json_events, parse_timestamp_str, sse_events_to_json_array,
    strip_query,
};
use crate::types::{
    GROK_USAGE_SOURCE_CLI, GatewayError, NormalizedUsage, Provider, QuotaSnapshot, QuotaWindow,
};
use chrono::{DateTime, Duration, Utc};
use std::collections::HashMap;

const SOURCE_CLI: &str = "grok-cli";
const TICKS_PER_USD: f64 = 10_000_000_000.0;

#[must_use]
pub fn parse_http(exchange: &HttpExchange<'_>) -> ParsedExchange {
    let mut parsed = ParsedExchange::default();
    let path = strip_query(exchange.path);

    if exchange.method.eq_ignore_ascii_case("GET") && path == "/v1/settings" {
        let resp_bytes = maybe_decompress_body(exchange.response_headers, exchange.response_body);
        let json = parse_json_or_null(&resp_bytes);
        let plan_tier = json
            .get("subscription_tier_display")
            .or_else(|| json.get("subscription_tier"))
            .or_else(|| json.get("tier"))
            .and_then(|v| v.as_str())
            .map(str::to_owned);
        let windows = parse_x_ratelimit_headers(exchange.response_headers, exchange.ended_at);
        if plan_tier.is_some() || !windows.is_empty() {
            parsed.quotas.push(QuotaSnapshot {
                provider: Provider::Xai.into(),
                account_key: "default".to_owned(),
                source_cli: SOURCE_CLI.to_owned(),
                host: exchange.caller_host.to_owned(),
                plan_tier,
                credits_balance: None,
                windows,
                captured_at: exchange.ended_at,
            });
        }
        return parsed;
    }

    let windows = parse_x_ratelimit_headers(exchange.response_headers, exchange.ended_at);
    if !windows.is_empty() {
        parsed.quotas.push(QuotaSnapshot {
            provider: Provider::Xai.into(),
            account_key: "default".to_owned(),
            source_cli: SOURCE_CLI.to_owned(),
            host: exchange.caller_host.to_owned(),
            plan_tier: None,
            credits_balance: None,
            windows,
            captured_at: exchange.ended_at,
        });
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
                if matches!(kind, Some("response.completed" | "response.done"))
                    && let Some(resp) = payload.get("response")
                {
                    if let Some(m) = resp.get("model").and_then(|v| v.as_str()) {
                        response_model = Some(m.to_owned());
                    }
                    if let Some(u) = resp.get("usage") {
                        usage = extract_grok_usage(u, resp);
                    }
                }
            }
            sse_events_to_json_array(&events)
        } else {
            let json = parse_json_or_null(&resp_bytes);
            if let Some(m) = json.get("model").and_then(|v| v.as_str()) {
                response_model = Some(m.to_owned());
            }
            if let Some(u) = json.get("usage") {
                usage = extract_grok_usage(u, &json);
            }
            json
        };

        let session_id = header_ci(exchange.request_headers, "x-grok-session-id")
            .or_else(|| header_ci(exchange.request_headers, "x-session-id"))
            .map(str::to_owned);

        let model = req_model
            .or_else(|| response_model.clone())
            .unwrap_or_else(|| "unknown".to_owned());

        parsed.turn = Some(build_subscription_turn(SubscriptionTurnInput {
            provider: Provider::Xai,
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

/// Parse a `grok usage --json` body into one weekly or monthly window.
///
/// `status` must be `ok`, `partialFailure` must be null, and `period` must be
/// `weekly` or `monthly`. Anything else is refused.
pub fn parse_grok_usage_body(
    json: &serde_json::Value,
    host: &str,
    captured_at: DateTime<Utc>,
) -> Result<QuotaSnapshot, GatewayError> {
    let status = json
        .get("status")
        .and_then(|v| v.as_str())
        .ok_or_else(|| GatewayError::BadRequest("grok usage status is missing".to_owned()))?;
    if status != "ok" {
        return Err(GatewayError::BadRequest(format!(
            "grok usage status is {status}"
        )));
    }
    if json.get("partialFailure").is_some_and(|v| !v.is_null()) {
        return Err(GatewayError::BadRequest(
            "grok usage reported a partial failure".to_owned(),
        ));
    }
    let plan = json
        .get("plan")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| GatewayError::BadRequest("grok usage plan is missing".to_owned()))?;
    let period = json
        .get("period")
        .and_then(|v| v.as_str())
        .ok_or_else(|| GatewayError::BadRequest("grok usage period is missing".to_owned()))?;
    let (window_id, window_label, window_kind) = match period {
        "weekly" => ("weekly", "Weekly", "weekly"),
        "monthly" => ("monthly", "Monthly", "monthly"),
        other => {
            return Err(GatewayError::BadRequest(format!(
                "grok usage period is {other}"
            )));
        }
    };
    let used_percent = json
        .get("usedPercent")
        .and_then(|v| v.as_f64())
        .filter(|n| n.is_finite() && (0.0..=100.0).contains(n))
        .ok_or_else(|| GatewayError::BadRequest("grok usage usedPercent is invalid".to_owned()))?;
    let resets_raw = json
        .get("resetsAt")
        .and_then(|v| v.as_str())
        .ok_or_else(|| GatewayError::BadRequest("grok usage resetsAt is missing".to_owned()))?;
    let resets_at = parse_timestamp_str(resets_raw)
        .ok_or_else(|| GatewayError::BadRequest("grok usage resetsAt is invalid".to_owned()))?;

    Ok(QuotaSnapshot {
        provider: Provider::Xai.into(),
        account_key: "default".to_owned(),
        source_cli: GROK_USAGE_SOURCE_CLI.to_owned(),
        host: host.to_owned(),
        plan_tier: Some(plan.to_owned()),
        credits_balance: None,
        windows: vec![QuotaWindow {
            window_id: window_id.to_owned(),
            window_label: window_label.to_owned(),
            window_kind: window_kind.to_owned(),
            used_percent,
            resets_at: Some(resets_at),
        }],
        captured_at,
    })
}

fn extract_grok_usage(u: &serde_json::Value, response_obj: &serde_json::Value) -> NormalizedUsage {
    let mut usage = extract_responses_usage(u, response_obj);
    let ticks = u
        .get("cost_in_usd_ticks")
        .or_else(|| response_obj.get("cost_in_usd_ticks"))
        .and_then(|v| v.as_u64().map(|n| n as f64).or_else(|| v.as_f64()));
    if let Some(t) = ticks {
        usage.provider_reported_cost_usd = Some(t / TICKS_PER_USD);
    }
    usage
}

fn parse_x_ratelimit_headers(
    headers: &HashMap<String, String>,
    now: DateTime<Utc>,
) -> Vec<QuotaWindow> {
    let mut windows = Vec::new();
    for (suffix, window_id, label, kind) in [
        ("-requests", "requests", "requests limit", "requests"),
        ("-tokens", "tokens", "tokens limit", "tokens"),
        ("", "default", "rate limit", "rate_limit"),
    ] {
        let limit_name = format!("x-ratelimit-limit{suffix}");
        let rem_name = format!("x-ratelimit-remaining{suffix}");
        let reset_name = format!("x-ratelimit-reset{suffix}");

        let Some(limit) =
            header_ci(headers, &limit_name).and_then(|s| s.trim().parse::<f64>().ok())
        else {
            continue;
        };
        let Some(remaining) =
            header_ci(headers, &rem_name).and_then(|s| s.trim().parse::<f64>().ok())
        else {
            continue;
        };
        if limit <= 0.0 {
            continue;
        }
        let used_percent = (((limit - remaining) / limit) * 100.0).clamp(0.0, 100.0);
        let resets_at =
            header_ci(headers, &reset_name).and_then(|raw| parse_ratelimit_reset(raw, now));

        windows.push(QuotaWindow {
            window_id: window_id.to_owned(),
            window_label: label.to_owned(),
            window_kind: kind.to_owned(),
            used_percent,
            resets_at,
        });
    }
    windows
}

fn parse_ratelimit_reset(raw: &str, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    let trimmed = raw.trim();
    if let Some(dt) = parse_timestamp_str(trimmed) {
        // Distinguish small relative seconds (e.g. "30") from epoch timestamps (> 1_000_000_000).
        if dt.timestamp() > 1_000_000_000 {
            return Some(dt);
        }
    }
    if let Ok(secs) = trimmed.parse::<f64>() {
        return Some(now + Duration::milliseconds((secs * 1000.0) as i64));
    }
    parse_human_duration(trimmed).map(|d| now + d)
}

fn parse_human_duration(raw: &str) -> Option<Duration> {
    let mut total_ms: i64 = 0;
    let mut num_buf = String::new();
    let mut chars = raw.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch.is_ascii_digit() || ch == '.' {
            num_buf.push(ch);
            continue;
        }
        let val = num_buf.parse::<f64>().ok()?;
        num_buf.clear();
        let unit = if ch == 'm' && chars.peek() == Some(&'s') {
            chars.next();
            "ms"
        } else {
            match ch {
                'h' => "h",
                'm' => "m",
                's' => "s",
                _ => return None,
            }
        };
        let mult_ms = match unit {
            "h" => 3_600_000.0,
            "m" => 60_000.0,
            "s" => 1_000.0,
            "ms" => 1.0,
            _ => return None,
        };
        total_ms += (val * mult_ms) as i64;
    }
    if !num_buf.is_empty() {
        let secs = num_buf.parse::<f64>().ok()?;
        total_ms += (secs * 1_000.0) as i64;
    }
    if total_ms > 0 {
        Some(Duration::milliseconds(total_ms))
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parsers::parse_http_exchange;

    #[test]
    fn parses_grok_responses_sse_and_cost_ticks() -> Result<(), Box<dyn std::error::Error>> {
        let mut req_headers = HashMap::new();
        req_headers.insert("x-grok-session-id".to_owned(), "grok-sess-42".to_owned());

        let mut resp_headers = HashMap::new();
        resp_headers.insert("content-type".to_owned(), "text/event-stream".to_owned());
        resp_headers.insert("x-ratelimit-limit-requests".to_owned(), "100".to_owned());
        resp_headers.insert("x-ratelimit-remaining-requests".to_owned(), "75".to_owned());
        resp_headers.insert("x-ratelimit-reset-requests".to_owned(), "2m30s".to_owned());

        let req_body = br#"{"model":"grok-4","stream":true,"input":"explain rustls"}"#;
        let sse_body = concat!(
            "event: response.completed\n",
            "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_xai_1\",\"model\":\"grok-4-0709\",\"usage\":{\"input_tokens\":1200,\"input_tokens_details\":{\"cached_tokens\":300},\"output_tokens\":450,\"output_tokens_details\":{\"reasoning_tokens\":120},\"total_tokens\":1650,\"cost_in_usd_ticks\":25000000}}}\n\n",
            "data: [DONE]\n\n"
        );

        let t0 = Utc::now();
        let ex = HttpExchange {
            host: "cli-chat-proxy.grok.com",
            method: "POST",
            path: "/v1/responses",
            status_code: 200,
            request_headers: &req_headers,
            response_headers: &resp_headers,
            request_body: req_body,
            response_body: sse_body.as_bytes(),
            caller_host: "desktop",
            started_at: t0,
            ended_at: t0 + chrono::Duration::milliseconds(310),
        };

        let parsed = parse_http_exchange(&ex);
        let turn = parsed.turn.ok_or("expected grok turn")?;
        assert_eq!(turn.provider, Provider::Xai);
        assert_eq!(turn.model, "grok-4");
        assert_eq!(turn.response_model.as_deref(), Some("grok-4-0709"));
        assert_eq!(turn.caller.session_id.as_deref(), Some("grok-sess-42"));
        assert_eq!(turn.usage.input_tokens, 1200);
        assert_eq!(turn.usage.cached_input_tokens, 300);
        assert_eq!(turn.usage.output_tokens, 450);
        assert_eq!(turn.usage.reasoning_tokens, 120);
        assert_eq!(turn.usage.total_tokens, 1650);
        let cost = turn
            .usage
            .provider_reported_cost_usd
            .ok_or("expected reported cost")?;
        assert!((cost - 0.0025).abs() < 1e-9);

        assert_eq!(parsed.quotas.len(), 1);
        assert_eq!(parsed.quotas[0].windows.len(), 1);
        assert!((parsed.quotas[0].windows[0].used_percent - 25.0).abs() < 1e-6);
        assert!(parsed.quotas[0].windows[0].resets_at.is_some());
        Ok(())
    }

    #[test]
    fn parses_grok_settings_tier() -> Result<(), Box<dyn std::error::Error>> {
        let headers = HashMap::new();
        let t0 = Utc::now();
        let ex = HttpExchange {
            host: "cli-chat-proxy.grok.com",
            method: "GET",
            path: "/v1/settings",
            status_code: 200,
            request_headers: &headers,
            response_headers: &headers,
            request_body: b"",
            response_body: br#"{"subscription_tier_display":"SuperGrok Heavy"}"#,
            caller_host: "macbook",
            started_at: t0,
            ended_at: t0,
        };
        let parsed = parse_http_exchange(&ex);
        assert!(parsed.turn.is_none());
        assert_eq!(parsed.quotas.len(), 1);
        assert_eq!(
            parsed.quotas[0].plan_tier.as_deref(),
            Some("SuperGrok Heavy")
        );
        assert_eq!(parsed.quotas[0].source_cli, "grok-cli");
        Ok(())
    }

    #[test]
    fn parses_grok_usage_json_as_the_weekly_plan() -> Result<(), GatewayError> {
        let body = serde_json::json!({
            "status": "ok",
            "plan": "Premium",
            "period": "weekly",
            "usedPercent": 20.5,
            "resetsAt": "2026-12-25T04:43:42Z",
            "payAsYouGo": { "mode": "unlimited", "usedCents": 0 },
            "partialFailure": null
        });
        let captured_at = Utc::now();
        let snapshot = parse_grok_usage_body(&body, "macbook", captured_at)?;
        assert_eq!(snapshot.provider, Provider::Xai.into());
        assert_eq!(snapshot.plan_tier.as_deref(), Some("Premium"));
        assert_eq!(snapshot.source_cli, GROK_USAGE_SOURCE_CLI);
        assert_eq!(snapshot.windows.len(), 1);
        assert_eq!(snapshot.windows[0].window_id, "weekly");
        assert_eq!(snapshot.windows[0].window_kind, "weekly");
        assert!((snapshot.windows[0].used_percent - 20.5).abs() < 1e-9);
        assert_eq!(
            snapshot.windows[0].resets_at.map(|t| t.to_rfc3339()),
            Some("2026-12-25T04:43:42+00:00".to_owned())
        );

        let partial = serde_json::json!({
            "status": "ok",
            "plan": "Premium",
            "period": "weekly",
            "usedPercent": 20.5,
            "resetsAt": "2026-12-25T04:43:42Z",
            "partialFailure": "usage endpoint timed out"
        });
        assert!(parse_grok_usage_body(&partial, "macbook", captured_at).is_err());
        let unknown = serde_json::json!({
            "status": "ok",
            "plan": "Premium",
            "period": "daily",
            "usedPercent": 1,
            "resetsAt": "2026-12-25T04:43:42Z",
            "partialFailure": null
        });
        assert!(parse_grok_usage_body(&unknown, "macbook", captured_at).is_err());
        Ok(())
    }
}
