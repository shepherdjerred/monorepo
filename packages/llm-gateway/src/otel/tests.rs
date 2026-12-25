use super::*;
use crate::types::{BillingMode, CallerContext, LlmSubject, NormalizedUsage, Provider};
use chrono::TimeZone;
use serde_json::json;

fn sample_turn(ts: DateTime<Utc>) -> CapturedTurn {
    CapturedTurn {
        trace_id: String::new(),
        span_id: "1111222233334444".to_owned(),
        parent_span_id: None,
        billing_mode: BillingMode::Api,
        provider: Provider::Anthropic,
        model: "claude-sonnet-4-6".to_owned(),
        response_model: Some("claude-sonnet-4-6-20260101".to_owned()),
        operation: "chat".to_owned(),
        endpoint: "/v1/messages".to_owned(),
        caller: CallerContext {
            caller: "scout-backend".to_owned(),
            workload: "report-gen".to_owned(),
            host: "karpathy".to_owned(),
            session_id: Some("sess-42".to_owned()),
            launch_id: Some("launch-77".to_owned()),
            hc_terminal: Some("t16w".to_owned()),
            agent_key: Some("antigravity:abc".to_owned()),
            subject: Some(LlmSubject {
                kind: "discord_user".to_owned(),
                id: "998877".to_owned(),
            }),
            ..Default::default()
        },
        status_code: 200,
        duration_ms: 850,
        usage: NormalizedUsage {
            input_tokens: 120,
            cache_read_tokens: 40,
            cache_write_tokens: 15,
            output_tokens: 60,
            ..Default::default()
        },
        ttft_ms: None,
        catalog_cost_usd: Some(0.0045),
        gross_catalog_cost_usd: None,
        complimentary_discount_usd: 0.0,
        cost_basis: None,
        cost_basis_model: None,
        fallback_count: 0,
        tier_rate_missing: false,
        request_headers: HashMap::new(),
        response_headers: HashMap::new(),
        request_body: json!({
            "messages": [{"role": "user", "content": "Bearer sk-should-be-redacted"}]
        }),
        response_body: json!({
            "content": [{"type": "text", "text": "Here is your match summary."}]
        }),
        started_at: ts,
        ended_at: ts + chrono::Duration::milliseconds(850),
    }
}

fn attr_value<'a>(attrs: &'a [Value], key: &str) -> Option<&'a Value> {
    attrs
        .iter()
        .find(|a| a.get("key").and_then(Value::as_str) == Some(key))
        .and_then(|a| a.get("value"))
}

#[test]
fn preserves_traceparent_and_emits_canonical_gen_ai_attributes()
-> Result<(), Box<dyn std::error::Error>> {
    let ts = Utc
        .with_ymd_and_hms(2026, 12, 16, 6, 3, 16)
        .single()
        .ok_or("invalid timestamp")?;
    let mut turn = sample_turn(ts);
    turn.request_headers.insert(
        "Traceparent".to_owned(),
        "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01".to_owned(),
    );

    let archive = ArchiveUploadResult {
        bucket: "llm-archive".to_owned(),
        key: "llm-archive/v1/2026/12/16/4bf92f3577b34da6a3ce929d0e0e4736/1111222233334444.json.gz"
            .to_owned(),
        sha256: "abcdef0123456789".to_owned(),
        compressed_bytes: 256,
        uncompressed_bytes: 512,
        uploaded: true,
    };

    let exporter = OtlpTraceExporter::new(
        Some("http://tempo.observability.svc:4318".to_owned()),
        "llm-gateway".to_owned(),
        vec![],
    )?;
    let payload = exporter.build_export_payload(&RedactedTurn::new(turn, &[]), Some(&archive))?;

    let span = &payload["resourceSpans"][0]["scopeSpans"][0]["spans"][0];
    assert_eq!(span["traceId"], "4bf92f3577b34da6a3ce929d0e0e4736");
    assert_eq!(span["spanId"], "1111222233334444");
    assert_eq!(span["parentSpanId"], "00f067aa0ba902b7");
    assert_eq!(span["name"], "chat claude-sonnet-4-6");
    assert_eq!(span["status"]["code"], 1);

    let attrs = span["attributes"].as_array().ok_or("missing attributes")?;
    for (key, expected) in [
        ("gen_ai.system", "anthropic"),
        ("gen_ai.operation.name", "chat"),
        ("gen_ai.request.model", "claude-sonnet-4-6"),
        ("gen_ai.response.model", "claude-sonnet-4-6-20260101"),
        ("llm.billing_mode", "api"),
        ("llm.caller", "scout-backend"),
        ("llm.workload", "report-gen"),
        ("llm.host", "karpathy"),
        ("llm.session_id", "sess-42"),
        ("llm.agent_key", "antigravity:abc"),
        ("llm.launch_id", "launch-77"),
        ("llm.hc_terminal", "t16w"),
        ("llm.subject.kind", "discord_user"),
        ("llm.subject.id", "998877"),
        ("llm.archive.bucket", "llm-archive"),
        ("llm.archive.sha256", "abcdef0123456789"),
    ] {
        assert_eq!(
            attr_value(attrs, key),
            Some(&json!({"stringValue": expected}))
        );
    }
    for (key, expected) in [
        ("gen_ai.usage.input_tokens", "120"),
        ("gen_ai.usage.output_tokens", "60"),
        ("gen_ai.usage.cache_read.input_tokens", "40"),
        ("gen_ai.usage.cache_creation.input_tokens", "15"),
    ] {
        assert_eq!(attr_value(attrs, key), Some(&json!({"intValue": expected})));
    }
    assert_eq!(
        attr_value(attrs, "llm.cost_usd"),
        Some(&json!({"doubleValue": 0.0045}))
    );

    let input_msgs = attr_value(attrs, "gen_ai.input.messages")
        .and_then(|v| v.get("stringValue"))
        .and_then(Value::as_str)
        .ok_or("missing input messages")?;
    assert!(!input_msgs.contains("sk-should-be-redacted"));
    assert!(input_msgs.contains("Bearer [REDACTED]"));

    Ok(())
}

#[test]
fn generates_valid_hex_ids_when_missing() -> Result<(), Box<dyn std::error::Error>> {
    let ts = Utc
        .with_ymd_and_hms(2026, 12, 16, 6, 3, 16)
        .single()
        .ok_or("invalid timestamp")?;
    let mut turn = sample_turn(ts);
    turn.span_id = String::new();

    let exporter = OtlpTraceExporter::new(None, "llm-gateway".to_owned(), vec![])?;
    let payload = exporter.build_export_payload(&RedactedTurn::new(turn, &[]), None)?;
    let span = &payload["resourceSpans"][0]["scopeSpans"][0]["spans"][0];
    let trace_id = span["traceId"].as_str().ok_or("missing traceId")?;
    let span_id = span["spanId"].as_str().ok_or("missing spanId")?;
    assert!(is_valid_hex_id(trace_id, 32));
    assert!(is_valid_hex_id(span_id, 16));
    assert!(span.get("parentSpanId").is_none());
    Ok(())
}
