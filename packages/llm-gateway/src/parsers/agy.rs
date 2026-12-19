use crate::parsers::{
    HttpExchange, ParsedExchange, SubscriptionTurnInput, build_subscription_turn, header_ci,
    is_sse_response, maybe_decompress_body, parse_json_or_null, parse_sse_json_events,
    parse_timestamp_value, sse_events_to_json_array, strip_query,
};
use crate::types::{NormalizedUsage, Provider, QuotaSnapshot, QuotaWindow};
use chrono::Utc;

const SOURCE_CLI: &str = "antigravity";

#[must_use]
pub fn parse_http(exchange: &HttpExchange<'_>) -> ParsedExchange {
    let mut parsed = ParsedExchange::default();
    let path = strip_query(exchange.path);

    if path.ends_with(":streamGenerateContent") || path.ends_with(":generateContent") {
        parsed.turn = parse_generate_content(exchange, path);
    } else if path.ends_with(":retrieveUserQuotaSummary") || path.ends_with(":retrieveUserQuota") {
        let resp_bytes = maybe_decompress_body(exchange.response_headers, exchange.response_body);
        let json = parse_json_or_null(&resp_bytes);
        if let Some(q) = parse_quota_summary(&json, exchange.caller_host, exchange.ended_at) {
            parsed.quotas.push(q);
        }
    } else if path.ends_with(":loadCodeAssist") {
        let resp_bytes = maybe_decompress_body(exchange.response_headers, exchange.response_body);
        let json = parse_json_or_null(&resp_bytes);
        if let Some(q) = parse_load_code_assist(&json, exchange.caller_host, exchange.ended_at) {
            parsed.quotas.push(q);
        }
    }

    parsed
}

fn parse_generate_content(
    exchange: &HttpExchange<'_>,
    path: &str,
) -> Option<crate::types::CapturedTurn> {
    let req_bytes = maybe_decompress_body(exchange.request_headers, exchange.request_body);
    let req_json = parse_json_or_null(&req_bytes);
    let req_model = req_json
        .get("model")
        .and_then(|v| v.as_str())
        .map(strip_models_prefix)
        .map(str::to_owned);

    let resp_bytes = maybe_decompress_body(exchange.response_headers, exchange.response_body);
    let mut response_model: Option<String> = None;
    let mut usage = NormalizedUsage::default();

    let resp_json = if is_sse_response(exchange.response_headers, &resp_bytes) {
        let events = parse_sse_json_events(&resp_bytes);
        for (_, chunk) in &events {
            let root = chunk.get("response").unwrap_or(chunk);
            if let Some(mv) = root.get("modelVersion").and_then(|v| v.as_str()) {
                response_model = Some(mv.to_owned());
            }
            if let Some(um) = root.get("usageMetadata") {
                usage = extract_gemini_usage(um);
            }
        }
        sse_events_to_json_array(&events)
    } else {
        let json = parse_json_or_null(&resp_bytes);
        let root = json.get("response").unwrap_or(&json);
        if let Some(mv) = root.get("modelVersion").and_then(|v| v.as_str()) {
            response_model = Some(mv.to_owned());
        }
        if let Some(um) = root.get("usageMetadata") {
            usage = extract_gemini_usage(um);
        }
        json
    };

    let session_id = header_ci(exchange.request_headers, "x-session-id")
        .or_else(|| {
            req_json
                .get("user_prompt_id")
                .or_else(|| req_json.get("request").and_then(|r| r.get("sessionId")))
                .and_then(|v| v.as_str())
        })
        .map(str::to_owned);

    let model = req_model
        .or_else(|| response_model.clone())
        .unwrap_or_else(|| "unknown".to_owned());

    Some(build_subscription_turn(SubscriptionTurnInput {
        provider: Provider::Google,
        caller_name: SOURCE_CLI,
        caller_host: exchange.caller_host,
        session_id,
        model,
        response_model,
        operation: "streamGenerateContent",
        endpoint: path,
        status_code: exchange.status_code,
        usage,
        request_headers: exchange.request_headers,
        response_headers: exchange.response_headers,
        request_body: req_json,
        response_body: resp_json,
        started_at: exchange.started_at,
        ended_at: exchange.ended_at,
    }))
}

/// Thinking-level suffixes Antigravity appends to model ids (`claude-opus-5-5-medium`,
/// `gemini-4-neon-high`); the pricing catalog keys the base model.
const THINKING_LEVEL_SUFFIXES: [&str; 6] =
    ["-minimal", "-low", "-medium", "-high", "-xhigh", "-max"];

/// The catalog id for an Antigravity model name: the name without its thinking-level suffix.
#[must_use]
pub fn catalog_model_id(model: &str) -> &str {
    THINKING_LEVEL_SUFFIXES
        .iter()
        .find_map(|suffix| model.strip_suffix(suffix))
        .unwrap_or(model)
}

fn strip_models_prefix(raw: &str) -> &str {
    raw.strip_prefix("models/").unwrap_or(raw)
}

fn extract_gemini_usage(um: &serde_json::Value) -> NormalizedUsage {
    let prompt = um
        .get("promptTokenCount")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let candidates = um
        .get("candidatesTokenCount")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let thoughts = um
        .get("thoughtsTokenCount")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let cached = um
        .get("cachedContentTokenCount")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let total = um
        .get("totalTokenCount")
        .and_then(|v| v.as_u64())
        .unwrap_or(prompt + candidates + thoughts);

    // Gemini's candidatesTokenCount excludes thoughtsTokenCount when total = prompt + candidates + thoughts.
    let output_tokens = if thoughts > 0 && total >= prompt + candidates + thoughts {
        candidates + thoughts
    } else {
        candidates
    };

    NormalizedUsage {
        input_tokens: prompt,
        cached_input_tokens: cached,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        cache_write_5m_tokens: 0,
        cache_write_1h_tokens: 0,
        output_tokens,
        reasoning_tokens: thoughts,
        total_tokens: total,
        service_tier: None,
        web_search_requests: 0,
        provider_reported_cost_usd: None,
        ..NormalizedUsage::default()
    }
}

fn parse_quota_summary(
    json: &serde_json::Value,
    caller_host: &str,
    captured_at: chrono::DateTime<Utc>,
) -> Option<QuotaSnapshot> {
    let root = json.get("quotaSummary").unwrap_or(json);
    let mut windows = Vec::new();

    // Named keys (5h / fiveHour / five_hour, weekly / sevenDay / seven_day / 7d)
    for (keys, id, label, kind) in [
        (
            &["5h", "fiveHour", "five_hour"][..],
            "5h",
            "5h window",
            "5h",
        ),
        (
            &["weekly", "sevenDay", "seven_day", "7d"][..],
            "weekly",
            "weekly window",
            "weekly",
        ),
    ] {
        for key in keys {
            if let Some(obj) = root.get(*key)
                && let Some(w) = parse_fraction_window(id, label, kind, obj)
            {
                windows.push(w);
                break;
            }
        }
    }

    // Array buckets (`buckets`, `quotaBuckets`, `windows`, `quotas`)
    for array_key in ["buckets", "quotaBuckets", "windows", "quotas"] {
        if let Some(arr) = root.get(array_key).and_then(|v| v.as_array()) {
            for (idx, item) in arr.iter().enumerate() {
                let raw_win = item
                    .get("window")
                    .or_else(|| item.get("windowId"))
                    .or_else(|| item.get("windowKind"))
                    .or_else(|| item.get("modelId"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let (id, label, kind) = classify_agy_window(raw_win, idx);
                if let Some(w) = parse_fraction_window(&id, &label, &kind, item) {
                    windows.push(w);
                }
            }
        }
    }

    if windows.is_empty() {
        return None;
    }

    let plan_tier = root
        .get("tier")
        .or_else(|| root.get("planTier"))
        .and_then(|v| v.as_str())
        .map(str::to_owned);

    Some(QuotaSnapshot {
        provider: Provider::Google,
        account_key: "default".to_owned(),
        source_cli: SOURCE_CLI.to_owned(),
        host: caller_host.to_owned(),
        plan_tier,
        credits_balance: None,
        windows,
        captured_at,
    })
}

fn classify_agy_window(raw: &str, idx: usize) -> (String, String, String) {
    let lower = raw.to_ascii_lowercase();
    if lower == "5h" || lower.contains("five_hour") || lower.contains("5h") {
        ("5h".to_owned(), "5h window".to_owned(), "5h".to_owned())
    } else if lower == "weekly" || lower == "7d" || lower.contains("week") {
        (
            "weekly".to_owned(),
            "weekly window".to_owned(),
            "weekly".to_owned(),
        )
    } else if raw.is_empty() {
        let id = format!("bucket_{idx}");
        (id.clone(), id, "quota".to_owned())
    } else {
        (raw.to_owned(), raw.to_owned(), raw.to_owned())
    }
}

fn parse_fraction_window(
    window_id: &str,
    window_label: &str,
    window_kind: &str,
    obj: &serde_json::Value,
) -> Option<QuotaWindow> {
    let remaining_fraction = obj.get("remainingFraction").and_then(|v| v.as_f64())?;
    let used_percent = ((1.0 - remaining_fraction) * 100.0).clamp(0.0, 100.0);
    let resets_at = obj.get("resetTime").and_then(parse_timestamp_value);

    Some(QuotaWindow {
        window_id: window_id.to_owned(),
        window_label: window_label.to_owned(),
        window_kind: window_kind.to_owned(),
        used_percent,
        resets_at,
    })
}

fn parse_load_code_assist(
    json: &serde_json::Value,
    caller_host: &str,
    captured_at: chrono::DateTime<Utc>,
) -> Option<QuotaSnapshot> {
    let tier_obj = json.get("paidTier").or_else(|| json.get("currentTier"));
    let plan_tier = tier_obj.and_then(|t| {
        t.get("name")
            .or_else(|| t.get("id"))
            .and_then(|v| v.as_str())
            .map(str::to_owned)
    });

    let credits_balance = json.get("availableCredits").and_then(format_credits);

    if plan_tier.is_none() && credits_balance.is_none() {
        return None;
    }

    Some(QuotaSnapshot {
        provider: Provider::Google,
        account_key: "default".to_owned(),
        source_cli: SOURCE_CLI.to_owned(),
        host: caller_host.to_owned(),
        plan_tier,
        credits_balance,
        windows: Vec::new(),
        captured_at,
    })
}

fn format_credits(val: &serde_json::Value) -> Option<String> {
    match val {
        serde_json::Value::String(s) => Some(s.clone()),
        serde_json::Value::Number(n) => Some(n.to_string()),
        serde_json::Value::Array(arr) => {
            let mut parts = Vec::new();
            for item in arr {
                if let Some(amt) = item
                    .get("creditAmount")
                    .or_else(|| item.get("amount"))
                    .and_then(|v| match v {
                        serde_json::Value::String(s) => Some(s.clone()),
                        serde_json::Value::Number(n) => Some(n.to_string()),
                        _ => None,
                    })
                {
                    parts.push(amt);
                }
            }
            if parts.is_empty() {
                None
            } else {
                Some(parts.join(","))
            }
        }
        serde_json::Value::Object(map) => map
            .get("creditAmount")
            .or_else(|| map.get("amount"))
            .and_then(format_credits),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parsers::parse_http_exchange;
    use std::collections::HashMap;

    #[test]
    fn parses_agy_stream_generate_content_sse() -> Result<(), Box<dyn std::error::Error>> {
        let req_headers = HashMap::new();
        let mut resp_headers = HashMap::new();
        resp_headers.insert("content-type".to_owned(), "text/event-stream".to_owned());

        let req_body = br#"{"model":"gemini-2.5-pro","project":"proj-1","request":{"contents":[{"role":"user","parts":[{"text":"hi"}]}]}}"#;
        let sse_body = concat!(
            "data: {\"response\":{\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Hello\"}]}}],\"usageMetadata\":{\"promptTokenCount\":900,\"candidatesTokenCount\":10,\"thoughtsTokenCount\":50,\"totalTokenCount\":960},\"modelVersion\":\"gemini-2.5-pro-preview-06-05\"}}\n\n",
            "data: {\"response\":{\"candidates\":[{\"content\":{\"parts\":[{\"text\":\" world\"}]}}],\"usageMetadata\":{\"promptTokenCount\":900,\"candidatesTokenCount\":140,\"thoughtsTokenCount\":180,\"cachedContentTokenCount\":300,\"totalTokenCount\":1220},\"modelVersion\":\"gemini-2.5-pro-preview-06-05\"}}\n\n"
        );

        let t0 = Utc::now();
        let ex = HttpExchange {
            host: "daily-cloudcode-pa.googleapis.com",
            method: "POST",
            path: "/v1internal:streamGenerateContent?alt=sse",
            status_code: 200,
            request_headers: &req_headers,
            response_headers: &resp_headers,
            request_body: req_body,
            response_body: sse_body.as_bytes(),
            caller_host: "macbook",
            started_at: t0,
            ended_at: t0 + chrono::Duration::milliseconds(300),
        };

        let parsed = parse_http_exchange(&ex);
        let turn = parsed.turn.ok_or("expected agy turn")?;
        assert_eq!(turn.provider, Provider::Google);
        assert_eq!(turn.model, "gemini-2.5-pro");
        assert_eq!(
            turn.response_model.as_deref(),
            Some("gemini-2.5-pro-preview-06-05")
        );
        assert_eq!(turn.usage.input_tokens, 900);
        assert_eq!(turn.usage.cached_input_tokens, 300);
        assert_eq!(turn.usage.reasoning_tokens, 180);
        assert_eq!(turn.usage.output_tokens, 320);
        assert_eq!(turn.usage.total_tokens, 1220);

        // Thinking-level model names price as their base catalog model.
        let catalog = crate::catalog::ModelCatalog::from_file(
            &std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../llm-models/src/catalog.json"),
        )?;
        let mut leveled = turn;
        leveled.model = "claude-opus-5-5-medium".to_owned();
        let base_cost =
            catalog.compute_cost_usd("claude-opus-5-5", &leveled.usage, leveled.ended_at);
        assert!(base_cost.is_some_and(|cost| cost > 0.0));
        assert_eq!(
            crate::parsers::price_captured_turn(&catalog, &leveled),
            base_cost
        );
        Ok(())
    }

    #[test]
    fn parses_agy_quota_summary_and_load_code_assist() -> Result<(), Box<dyn std::error::Error>> {
        let headers = HashMap::new();
        let t0 = Utc::now();

        let quota_body = br#"{"5h":{"remainingFraction":0.625,"resetTime":"2026-12-16T11:00:00Z"},"weekly":{"remainingFraction":0.85,"resetTime":"2026-12-23T00:00:00Z"}}"#;
        let q_ex = HttpExchange {
            host: "daily-cloudcode-pa.googleapis.com",
            method: "POST",
            path: "/v1internal:retrieveUserQuotaSummary",
            status_code: 200,
            request_headers: &headers,
            response_headers: &headers,
            request_body: b"{}",
            response_body: quota_body,
            caller_host: "macbook",
            started_at: t0,
            ended_at: t0,
        };
        let q_parsed = parse_http_exchange(&q_ex);
        assert_eq!(q_parsed.quotas.len(), 1);
        let q = &q_parsed.quotas[0];
        assert_eq!(q.provider, Provider::Google);
        assert_eq!(q.windows.len(), 2);
        assert!((q.windows[0].used_percent - 37.5).abs() < 1e-6);
        assert!((q.windows[1].used_percent - 15.0).abs() < 1e-6);

        let lca_body = br#"{"paidTier":{"id":"g1-pro-tier","name":"Google AI Pro"},"availableCredits":[{"creditType":"GOOGLE_ONE_AI","creditAmount":"1200"}]}"#;
        let lca_ex = HttpExchange {
            host: "daily-cloudcode-pa.googleapis.com",
            method: "POST",
            path: "/v1internal:loadCodeAssist",
            status_code: 200,
            request_headers: &headers,
            response_headers: &headers,
            request_body: b"{}",
            response_body: lca_body,
            caller_host: "macbook",
            started_at: t0,
            ended_at: t0,
        };
        let lca_parsed = parse_http_exchange(&lca_ex);
        assert_eq!(lca_parsed.quotas.len(), 1);
        assert_eq!(
            lca_parsed.quotas[0].plan_tier.as_deref(),
            Some("Google AI Pro")
        );
        assert_eq!(
            lca_parsed.quotas[0].credits_balance.as_deref(),
            Some("1200")
        );
        Ok(())
    }

    #[test]
    fn catalog_model_id_strips_thinking_level_suffixes() {
        assert_eq!(
            catalog_model_id("claude-opus-5-5-medium"),
            "claude-opus-5-5"
        );
        assert_eq!(catalog_model_id("gemini-4-neon-high"), "gemini-4-neon");
        assert_eq!(
            catalog_model_id("gemini-3.5-flash-lite"),
            "gemini-3.5-flash-lite"
        );
    }
}
