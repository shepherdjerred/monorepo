use super::agy_quota::{FLAT_QUOTA_FIELDS, classify_quota_shape, classify_quota_status};
use crate::parsers::{
    HttpExchange, ParsedExchange, SubscriptionTurnInput, build_subscription_turn, header_ci,
    is_sse_response, maybe_decompress_body, parse_json_or_null, parse_sse_json_events,
    parse_timestamp_value, sse_events_to_json_array, strip_query,
};
use crate::types::{
    AgyQuotaResponse, AgyQuotaRpc, NormalizedUsage, Provider, QuotaSnapshot, QuotaWindow,
};
use chrono::Utc;
use std::collections::HashSet;

const SOURCE_CLI: &str = "antigravity";

#[must_use]
pub fn parse_http(exchange: &HttpExchange<'_>) -> ParsedExchange {
    let mut parsed = ParsedExchange::default();
    let path = strip_query(exchange.path);

    let rpc = match path.rsplit_once(':').map(|(_, rpc)| rpc) {
        Some("streamGenerateContent" | "generateContent") => {
            parsed.turn = parse_generate_content(exchange, path);
            return parsed;
        }
        Some("retrieveUserQuotaSummary") => AgyQuotaRpc::RetrieveUserQuotaSummary,
        Some("retrieveUserQuota") => AgyQuotaRpc::RetrieveUserQuota,
        Some("loadCodeAssist") => AgyQuotaRpc::LoadCodeAssist,
        Some("fetchAvailableModels") => AgyQuotaRpc::FetchAvailableModels,
        _ => return parsed,
    };

    let resp_bytes = maybe_decompress_body(exchange.response_headers, exchange.response_body);
    let json = parse_json_or_null(&resp_bytes);
    parsed.agy_quota_response = Some(AgyQuotaResponse {
        rpc,
        status: classify_quota_status(exchange.status_code),
        shape: classify_quota_shape(&json, resp_bytes.is_empty()),
    });

    let quota = match rpc {
        AgyQuotaRpc::RetrieveUserQuota | AgyQuotaRpc::RetrieveUserQuotaSummary => {
            parse_quota_summary(&json, exchange.caller_host, exchange.ended_at)
        }
        AgyQuotaRpc::LoadCodeAssist => {
            parse_load_code_assist(&json, exchange.caller_host, exchange.ended_at)
        }
        AgyQuotaRpc::FetchAvailableModels => None,
    };
    if let Some(quota) = quota {
        parsed.quotas.push(quota);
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

struct AgyBucket<'a> {
    pool_hint: Option<&'a str>,
    item: &'a serde_json::Value,
}

fn parse_quota_summary(
    json: &serde_json::Value,
    caller_host: &str,
    captured_at: chrono::DateTime<Utc>,
) -> Option<QuotaSnapshot> {
    let root = if json.pointer("/command/data/groups").is_some() {
        json.pointer("/command/data")?
    } else {
        json.get("quotaSummary").unwrap_or(json)
    };
    let buckets = collect_agy_buckets(root)?;
    let mut windows = Vec::with_capacity(buckets.len());
    let mut seen = HashSet::with_capacity(buckets.len());
    for bucket in buckets {
        let window = parse_classified_bucket(&bucket)?;
        if !seen.insert(window.window_id.clone()) {
            return None;
        }
        windows.push(window);
    }

    let plan_tier = root
        .get("tier")
        .or_else(|| root.get("planTier"))
        .and_then(|v| v.as_str())
        .map(str::to_owned);

    Some(QuotaSnapshot {
        provider: Provider::Google.into(),
        account_key: "default".to_owned(),
        source_cli: SOURCE_CLI.to_owned(),
        host: caller_host.to_owned(),
        plan_tier,
        credits_balance: None,
        windows,
        captured_at,
    })
}

/// Groups name the pool. A flat bucket names it with `pool` or `model`.
fn collect_agy_buckets(root: &serde_json::Value) -> Option<Vec<AgyBucket<'_>>> {
    if let Some(groups) = root.get("groups").and_then(|v| v.as_array()) {
        if groups.is_empty() {
            return None;
        }
        let mut out = Vec::new();
        for group in groups {
            let name = group
                .get("name")
                .or_else(|| group.get("displayName"))
                .and_then(|v| v.as_str());
            let items = group.get("buckets").and_then(|v| v.as_array())?;
            if items.is_empty() {
                return None;
            }
            for item in items {
                out.push(AgyBucket {
                    pool_hint: name,
                    item,
                });
            }
        }
        return Some(out);
    }

    for key in FLAT_QUOTA_FIELDS {
        if let Some(items) = root.get(key).and_then(|v| v.as_array())
            && !items.is_empty()
        {
            return Some(
                items
                    .iter()
                    .map(|item| AgyBucket {
                        pool_hint: item
                            .get("pool")
                            .or_else(|| item.get("model"))
                            .or_else(|| item.get("modelId"))
                            .or_else(|| item.get("group"))
                            .or_else(|| item.get("bucketId"))
                            .or_else(|| item.get("id"))
                            .and_then(|v| v.as_str()),
                        item,
                    })
                    .collect(),
            );
        }
    }
    None
}

fn parse_classified_bucket(bucket: &AgyBucket<'_>) -> Option<QuotaWindow> {
    let pool = resolve_agy_pool(bucket.pool_hint, bucket.item)?;
    let raw_window = bucket
        .item
        .get("window")
        .or_else(|| bucket.item.get("windowId"))
        .or_else(|| bucket.item.get("windowKind"))
        .and_then(|v| v.as_str())?;
    let duration = classify_agy_duration(raw_window)?;
    let (window_id, window_label, window_kind) = agy_window_identity(pool, duration)?;
    let remaining = remaining_fraction(bucket.item)?;
    let resets_at = reset_at(bucket.item)?;
    Some(QuotaWindow {
        window_id,
        window_label,
        window_kind,
        used_percent: ((1.0 - remaining) * 100.0).clamp(0.0, 100.0),
        resets_at,
    })
}

fn resolve_agy_pool(hint: Option<&str>, item: &serde_json::Value) -> Option<&'static str> {
    let explicit = item
        .get("pool")
        .or_else(|| item.get("model"))
        .or_else(|| item.get("modelId"))
        .or_else(|| item.get("group"))
        .or_else(|| item.get("bucketId"))
        .or_else(|| item.get("id"))
        .and_then(|v| v.as_str());
    let hinted = hint.and_then(classify_agy_pool);
    let named = explicit.and_then(classify_agy_pool);
    match (hinted, named) {
        (Some(pool), Some(other)) if pool != other => None,
        (Some(pool), _) => Some(pool),
        (None, Some(pool)) => Some(pool),
        (None, None) => None,
    }
}

fn classify_agy_pool(raw: &str) -> Option<&'static str> {
    let lower = raw.to_ascii_lowercase();
    let gemini = lower.contains("gemini")
        || lower == "1p"
        || lower.starts_with("1p-")
        || lower.starts_with("1p_")
        || lower.contains("first-party")
        || lower.contains("first_party");
    let third = lower.contains("claude")
        || lower.contains("gpt")
        || lower == "3p"
        || lower.starts_with("3p-")
        || lower.starts_with("3p_")
        || lower.contains("third-party")
        || lower.contains("third_party");
    match (gemini, third) {
        (true, false) => Some("gemini"),
        (false, true) => Some("3p"),
        _ => None,
    }
}

fn classify_agy_duration(raw: &str) -> Option<&'static str> {
    match raw.to_ascii_lowercase().as_str() {
        "5h" | "five_hour" | "five-hour" | "fivehour" => Some("5h"),
        "weekly" | "7d" | "seven_day" | "seven-day" => Some("weekly"),
        _ => None,
    }
}

fn agy_window_identity(pool: &str, duration: &str) -> Option<(String, String, String)> {
    let (pool_id, pool_label) = match pool {
        "gemini" => ("gemini", "Gemini"),
        "3p" => ("3p", "Third-party"),
        _ => return None,
    };
    let (duration_label, kind) = match duration {
        "5h" => ("5h", "5h"),
        "weekly" => ("Weekly", "weekly"),
        _ => return None,
    };
    Some((
        format!("antigravity-{pool_id}-{duration}"),
        format!("{pool_label} {duration_label}"),
        kind.to_owned(),
    ))
}

fn remaining_fraction(obj: &serde_json::Value) -> Option<f64> {
    let value = obj
        .get("remainingFraction")
        .or_else(|| obj.get("remaining_fraction"))?
        .as_f64()?;
    (0.0..=1.0).contains(&value).then_some(value)
}

fn reset_at(obj: &serde_json::Value) -> Option<Option<chrono::DateTime<Utc>>> {
    let Some(value) = obj.get("resetTime").or_else(|| obj.get("reset_time")) else {
        return Some(None);
    };
    if value.is_null() {
        return Some(None);
    }
    parse_timestamp_value(value).map(Some)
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
        provider: Provider::Google.into(),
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
#[path = "agy_tests.rs"]
mod tests;
