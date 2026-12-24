//! Provider usage JSON normalization shared by the reverse proxy's HTTP and Realtime paths.

use crate::types::NormalizedUsage;
use serde_json::Value;

/// Merge every usage object a provider response may carry (`usage`, `x_groq.usage`,
/// `response.usage`, `message.usage`, `usageMetadata`) into `usage`, with the service tier the
/// response was served at.
pub(crate) fn extract_usage_from_value(usage: &mut NormalizedUsage, val: &Value) {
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
    // OpenAI reports the tier beside `usage`. Later events of a stream report the tier actually
    // used, so the last one wins.
    if let Some(tier) = val
        .get("service_tier")
        .or_else(|| val.pointer("/response/service_tier"))
        .and_then(Value::as_str)
    {
        usage.service_tier = Some(tier.to_owned());
    }
}

pub(crate) fn merge_usage_json(usage: &mut NormalizedUsage, val: &Value) {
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
    } else if let Some(v) = val
        .pointer("/input_token_details/cached_tokens")
        .and_then(Value::as_u64)
    {
        usage.cached_input_tokens = usage.cached_input_tokens.max(v);
    } else if let Some(v) = val.get("cachedContentTokenCount").and_then(Value::as_u64) {
        usage.cached_input_tokens = usage.cached_input_tokens.max(v);
    }

    // Realtime `response.done` reports `input_token_details` / `output_token_details`; Chat
    // Completions audio models report `prompt_tokens_details` / `completion_tokens_details`.
    if let Some(v) = val
        .pointer("/input_token_details/audio_tokens")
        .or_else(|| val.pointer("/prompt_tokens_details/audio_tokens"))
        .and_then(Value::as_u64)
    {
        usage.audio_input_tokens = usage.audio_input_tokens.max(v);
    }
    if let Some(v) = val
        .pointer("/input_token_details/cached_tokens_details/audio_tokens")
        .and_then(Value::as_u64)
    {
        usage.cached_audio_input_tokens = usage.cached_audio_input_tokens.max(v);
    }
    if let Some(v) = val
        .pointer("/output_token_details/audio_tokens")
        .or_else(|| val.pointer("/completion_tokens_details/audio_tokens"))
        .and_then(Value::as_u64)
    {
        usage.audio_output_tokens = usage.audio_output_tokens.max(v);
    }

    if let Some(v) = val.get("cache_read_tokens").and_then(Value::as_u64) {
        usage.cache_read_tokens = usage.cache_read_tokens.max(v);
    } else if let Some(v) = val.get("cache_read_input_tokens").and_then(Value::as_u64) {
        usage.cache_read_tokens = usage.cache_read_tokens.max(v);
    }

    if let Some(v) = val
        .get("cache_write_tokens")
        .or_else(|| val.pointer("/input_tokens_details/cache_write_tokens"))
        .or_else(|| val.pointer("/prompt_tokens_details/cache_write_tokens"))
        .and_then(Value::as_u64)
    {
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
    } else {
        // Gemini bills thinking at the output rate but leaves it out of `candidatesTokenCount`.
        let count = |key| val.get(key).and_then(Value::as_u64).unwrap_or(0);
        let billed = count("candidatesTokenCount").saturating_add(count("thoughtsTokenCount"));
        usage.output_tokens = usage.output_tokens.max(billed);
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
    if val.get("type").and_then(Value::as_str) == Some("duration")
        && let Some(seconds) = val.get("seconds").and_then(Value::as_f64)
    {
        usage.audio_duration_seconds = Some(seconds);
    }
    if let Some(cost) = val.get("cost").and_then(Value::as_f64) {
        usage.provider_reported_cost_usd = Some(cost);
    }
}

pub(crate) fn finalize_total_tokens(usage: &mut NormalizedUsage) {
    if usage.total_tokens == 0 {
        usage.total_tokens = usage
            .input_tokens
            .saturating_add(usage.cache_read_tokens)
            .saturating_add(usage.cache_write_tokens)
            .saturating_add(usage.output_tokens);
    }
}

pub(crate) fn accumulate_usage(acc: &mut NormalizedUsage, add: &NormalizedUsage) {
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
    acc.audio_input_tokens = acc
        .audio_input_tokens
        .saturating_add(add.audio_input_tokens);
    acc.cached_audio_input_tokens = acc
        .cached_audio_input_tokens
        .saturating_add(add.cached_audio_input_tokens);
    acc.audio_output_tokens = acc
        .audio_output_tokens
        .saturating_add(add.audio_output_tokens);
    acc.web_search_requests = acc
        .web_search_requests
        .saturating_add(add.web_search_requests);
    if add.service_tier.is_some() {
        acc.service_tier.clone_from(&add.service_tier);
    }
}
