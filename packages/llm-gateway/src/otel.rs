use crate::archive::ArchiveUploadResult;
use crate::config::GatewayConfig;
use crate::redact::{redact_json, redact_text};
use crate::types::{CapturedTurn, GatewayError};
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::time::Duration;
use uuid::Uuid;

const OTLP_TIMEOUT_SECS: u64 = 15;

#[derive(Debug, Clone)]
pub struct OtlpTraceExporter {
    endpoint: Option<String>,
    service_name: String,
    extra_secrets: Vec<String>,
    client: reqwest::Client,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ExportTraceServiceRequest {
    resource_spans: Vec<ResourceSpans>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ResourceSpans {
    resource: OtlpResource,
    scope_spans: Vec<ScopeSpans>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct OtlpResource {
    attributes: Vec<KeyValue>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ScopeSpans {
    scope: InstrumentationScope,
    spans: Vec<OtlpSpan>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct InstrumentationScope {
    name: String,
    version: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct OtlpSpan {
    trace_id: String,
    span_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    parent_span_id: Option<String>,
    name: String,
    kind: u8,
    start_time_unix_nano: String,
    end_time_unix_nano: String,
    attributes: Vec<KeyValue>,
    status: OtlpStatus,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct OtlpStatus {
    code: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct KeyValue {
    key: String,
    value: AnyValue,
}

#[derive(Debug, Serialize)]
enum AnyValue {
    #[serde(rename = "stringValue")]
    String(String),
    #[serde(rename = "intValue")]
    Int(String),
    #[serde(rename = "doubleValue")]
    Double(f64),
}

impl KeyValue {
    fn string(key: impl Into<String>, value: impl Into<String>) -> Self {
        Self {
            key: key.into(),
            value: AnyValue::String(value.into()),
        }
    }

    fn int(key: impl Into<String>, value: u64) -> Self {
        Self {
            key: key.into(),
            value: AnyValue::Int(value.to_string()),
        }
    }

    fn double(key: impl Into<String>, value: f64) -> Self {
        Self {
            key: key.into(),
            value: AnyValue::Double(value),
        }
    }
}

impl OtlpTraceExporter {
    pub fn from_config(config: &GatewayConfig) -> Result<Self, GatewayError> {
        Self::new(
            config.otlp_endpoint.clone(),
            config.service_name.clone(),
            config.configured_secret_values(),
        )
    }

    pub fn new(
        endpoint: Option<String>,
        service_name: String,
        extra_secrets: Vec<String>,
    ) -> Result<Self, GatewayError> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(OTLP_TIMEOUT_SECS))
            .build()
            .map_err(|err| {
                GatewayError::Internal(format!("failed to build OTLP HTTP client: {err}"))
            })?;
        Ok(Self::with_client(
            endpoint,
            service_name,
            extra_secrets,
            client,
        ))
    }

    #[must_use]
    pub fn with_client(
        endpoint: Option<String>,
        service_name: String,
        extra_secrets: Vec<String>,
        client: reqwest::Client,
    ) -> Self {
        let normalized_endpoint = endpoint.and_then(|e| {
            let trimmed = e.trim().trim_end_matches('/').to_owned();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        });
        Self {
            endpoint: normalized_endpoint,
            service_name,
            extra_secrets,
            client,
        }
    }

    #[must_use]
    pub fn is_enabled(&self) -> bool {
        self.endpoint.is_some()
    }

    pub fn build_export_payload(
        &self,
        turn: &CapturedTurn,
        archive: Option<&ArchiveUploadResult>,
    ) -> Result<Value, GatewayError> {
        let (trace_id, span_id, parent_span_id) = resolve_trace_ids(turn);
        let operation = if turn.operation.trim().is_empty() {
            "chat"
        } else {
            turn.operation.trim()
        };
        let span_name = format!("{operation} {}", turn.model);
        let response_model = turn.response_model.as_deref().unwrap_or(&turn.model);

        let cache_read_tokens = if turn.usage.cache_read_tokens > 0 {
            turn.usage.cache_read_tokens
        } else {
            turn.usage.cached_input_tokens
        };
        let cache_creation_tokens = if turn.usage.cache_write_tokens > 0 {
            turn.usage.cache_write_tokens
        } else {
            turn.usage.cache_write_5m_tokens + turn.usage.cache_write_1h_tokens
        };

        let input_messages = extract_input_messages(&turn.request_body, &self.extra_secrets)?;
        let output_messages = extract_output_messages(&turn.response_body, &self.extra_secrets)?;

        let mut attributes = vec![
            KeyValue::string("gen_ai.system", turn.provider.as_str()),
            KeyValue::string("gen_ai.operation.name", operation),
            KeyValue::string("gen_ai.request.model", &turn.model),
            KeyValue::string("gen_ai.response.model", response_model),
            KeyValue::int("gen_ai.usage.input_tokens", turn.usage.input_tokens),
            KeyValue::int("gen_ai.usage.output_tokens", turn.usage.output_tokens),
            KeyValue::int("gen_ai.usage.cache_read.input_tokens", cache_read_tokens),
            KeyValue::int(
                "gen_ai.usage.cache_creation.input_tokens",
                cache_creation_tokens,
            ),
            KeyValue::string("gen_ai.input.messages", input_messages),
            KeyValue::string("gen_ai.output.messages", output_messages),
            KeyValue::string("llm.billing_mode", turn.billing_mode.as_str()),
            KeyValue::string(
                "llm.caller",
                redact_text(&turn.caller.caller, &self.extra_secrets),
            ),
            KeyValue::string(
                "llm.workload",
                redact_text(&turn.caller.workload, &self.extra_secrets),
            ),
            KeyValue::string(
                "llm.host",
                redact_text(&turn.caller.host, &self.extra_secrets),
            ),
            KeyValue::int("http.response.status_code", u64::from(turn.status_code)),
        ];

        if let Some(session_id) = turn.caller.session_id.as_deref() {
            attributes.push(KeyValue::string(
                "llm.session_id",
                redact_text(session_id, &self.extra_secrets),
            ));
        }
        if let Some(subject) = turn.caller.subject.as_ref() {
            attributes.push(KeyValue::string("llm.subject.kind", &subject.kind));
            attributes.push(KeyValue::string("llm.subject.id", &subject.id));
        }
        if let Some(cost_usd) = turn
            .catalog_cost_usd
            .or(turn.usage.provider_reported_cost_usd)
        {
            attributes.push(KeyValue::double("llm.cost_usd", cost_usd));
        }
        if let Some(archive_ref) = archive {
            attributes.push(KeyValue::string("llm.archive.bucket", &archive_ref.bucket));
            attributes.push(KeyValue::string("llm.archive.key", &archive_ref.key));
            attributes.push(KeyValue::string("llm.archive.sha256", &archive_ref.sha256));
        }

        let start_nanos = timestamp_to_unix_nanos(turn.started_at);
        let end_nanos = timestamp_to_unix_nanos(turn.ended_at).max(start_nanos);

        let status = if turn.status_code < 400 {
            OtlpStatus {
                code: 1,
                message: None,
            }
        } else {
            OtlpStatus {
                code: 2,
                message: Some(format!("HTTP {}", turn.status_code)),
            }
        };

        let request = ExportTraceServiceRequest {
            resource_spans: vec![ResourceSpans {
                resource: OtlpResource {
                    attributes: vec![KeyValue::string("service.name", &self.service_name)],
                },
                scope_spans: vec![ScopeSpans {
                    scope: InstrumentationScope {
                        name: "llm-gateway".to_owned(),
                        version: env!("CARGO_PKG_VERSION").to_owned(),
                    },
                    spans: vec![OtlpSpan {
                        trace_id,
                        span_id,
                        parent_span_id,
                        name: span_name,
                        kind: 3, // SPAN_KIND_CLIENT
                        start_time_unix_nano: start_nanos.to_string(),
                        end_time_unix_nano: end_nanos.to_string(),
                        attributes,
                        status,
                    }],
                }],
            }],
        };

        serde_json::to_value(request).map_err(|err| {
            GatewayError::Internal(format!("failed to serialize OTLP trace payload: {err}"))
        })
    }

    pub async fn export_turn(
        &self,
        turn: &CapturedTurn,
        archive: Option<&ArchiveUploadResult>,
    ) -> Result<(), GatewayError> {
        let Some(endpoint) = self.endpoint.as_deref() else {
            return Ok(());
        };
        let payload = self.build_export_payload(turn, archive)?;
        let url = if endpoint.ends_with("/v1/traces") {
            endpoint.to_owned()
        } else {
            format!("{endpoint}/v1/traces")
        };

        let resp = self
            .client
            .post(&url)
            .header("content-type", "application/json")
            .json(&payload)
            .send()
            .await
            .map_err(|err| GatewayError::Upstream(format!("OTLP trace export failed: {err}")))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(GatewayError::Upstream(format!(
                "OTLP endpoint returned {status}: {body}"
            )));
        }
        Ok(())
    }
}

#[must_use]
pub fn parse_traceparent(header: &str) -> Option<(String, String)> {
    let parts: Vec<&str> = header.trim().split('-').collect();
    if parts.len() != 4 {
        return None;
    }
    let version = parts[0];
    let trace_id = parts[1];
    let parent_span_id = parts[2];
    let flags = parts[3];

    if version.len() != 2 || !version.bytes().all(|b| b.is_ascii_hexdigit()) || version == "ff" {
        return None;
    }
    if flags.len() != 2 || !flags.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    if !is_valid_hex_id(trace_id, 32) || !is_valid_hex_id(parent_span_id, 16) {
        return None;
    }
    Some((
        trace_id.to_ascii_lowercase(),
        parent_span_id.to_ascii_lowercase(),
    ))
}

#[must_use]
pub fn is_valid_hex_id(value: &str, expected_len: usize) -> bool {
    let trimmed = value.trim();
    trimmed.len() == expected_len
        && trimmed.bytes().all(|b| b.is_ascii_hexdigit())
        && trimmed.bytes().any(|b| b != b'0')
}

#[must_use]
pub fn generate_trace_id() -> String {
    Uuid::new_v4().simple().to_string()
}

#[must_use]
pub fn generate_span_id() -> String {
    let full = Uuid::new_v4().simple().to_string();
    full.get(..16)
        .map_or_else(|| "0000000000000001".to_owned(), str::to_owned)
}

fn find_traceparent<S: std::hash::BuildHasher>(
    headers: &HashMap<String, String, S>,
) -> Option<(String, String)> {
    headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("traceparent"))
        .and_then(|(_, v)| parse_traceparent(v))
}

fn resolve_trace_ids(turn: &CapturedTurn) -> (String, String, Option<String>) {
    let tp = find_traceparent(&turn.request_headers);

    let trace_id = if is_valid_hex_id(&turn.trace_id, 32) {
        turn.trace_id.trim().to_ascii_lowercase()
    } else if let Some(caller_trace) = turn
        .caller
        .trace_id
        .as_deref()
        .filter(|t| is_valid_hex_id(t, 32))
    {
        caller_trace.trim().to_ascii_lowercase()
    } else if let Some((tp_trace, _)) = tp.as_ref() {
        tp_trace.clone()
    } else {
        generate_trace_id()
    };

    let span_id = if is_valid_hex_id(&turn.span_id, 16) {
        turn.span_id.trim().to_ascii_lowercase()
    } else {
        generate_span_id()
    };

    let parent_span_id = turn
        .parent_span_id
        .as_deref()
        .filter(|s| is_valid_hex_id(s, 16))
        .map(|s| s.trim().to_ascii_lowercase())
        .or_else(|| {
            turn.caller
                .parent_span_id
                .as_deref()
                .filter(|s| is_valid_hex_id(s, 16))
                .map(|s| s.trim().to_ascii_lowercase())
        })
        .or_else(|| tp.map(|(_, tp_parent)| tp_parent));

    (trace_id, span_id, parent_span_id)
}

fn timestamp_to_unix_nanos(dt: DateTime<Utc>) -> u128 {
    let secs = i128::from(dt.timestamp());
    let subsec = i128::from(dt.timestamp_subsec_nanos());
    let total = secs * 1_000_000_000 + subsec;
    u128::try_from(total).unwrap_or(0)
}

fn extract_input_messages(body: &Value, extra_secrets: &[String]) -> Result<String, GatewayError> {
    let target = body
        .get("messages")
        .or_else(|| body.get("input"))
        .or_else(|| body.get("contents"))
        .unwrap_or(body);
    let redacted = redact_json(target, extra_secrets);
    serde_json::to_string(&redacted).map_err(|err| {
        GatewayError::Internal(format!("failed to serialize gen_ai.input.messages: {err}"))
    })
}

fn extract_output_messages(body: &Value, extra_secrets: &[String]) -> Result<String, GatewayError> {
    let target = body
        .get("choices")
        .or_else(|| body.get("content"))
        .or_else(|| body.get("output"))
        .or_else(|| body.get("candidates"))
        .unwrap_or(body);
    let redacted = redact_json(target, extra_secrets);
    serde_json::to_string(&redacted).map_err(|err| {
        GatewayError::Internal(format!("failed to serialize gen_ai.output.messages: {err}"))
    })
}

#[cfg(test)]
mod tests {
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
            catalog_cost_usd: Some(0.0045),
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
            key: "llm-archive/v1/2026/12/16/4bf92f3577b34da6a3ce929d0e0e4736/1111222233334444.json.gz".to_owned(),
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
        let payload = exporter.build_export_payload(&turn, Some(&archive))?;

        let span = &payload["resourceSpans"][0]["scopeSpans"][0]["spans"][0];
        assert_eq!(span["traceId"], "4bf92f3577b34da6a3ce929d0e0e4736");
        assert_eq!(span["spanId"], "1111222233334444");
        assert_eq!(span["parentSpanId"], "00f067aa0ba902b7");
        assert_eq!(span["name"], "chat claude-sonnet-4-6");
        assert_eq!(span["status"]["code"], 1);

        let attrs = span["attributes"].as_array().ok_or("missing attributes")?;
        assert_eq!(
            attr_value(attrs, "gen_ai.system"),
            Some(&json!({"stringValue": "anthropic"}))
        );
        assert_eq!(
            attr_value(attrs, "gen_ai.operation.name"),
            Some(&json!({"stringValue": "chat"}))
        );
        assert_eq!(
            attr_value(attrs, "gen_ai.request.model"),
            Some(&json!({"stringValue": "claude-sonnet-4-6"}))
        );
        assert_eq!(
            attr_value(attrs, "gen_ai.response.model"),
            Some(&json!({"stringValue": "claude-sonnet-4-6-20260101"}))
        );
        assert_eq!(
            attr_value(attrs, "gen_ai.usage.input_tokens"),
            Some(&json!({"intValue": "120"}))
        );
        assert_eq!(
            attr_value(attrs, "gen_ai.usage.output_tokens"),
            Some(&json!({"intValue": "60"}))
        );
        assert_eq!(
            attr_value(attrs, "gen_ai.usage.cache_read.input_tokens"),
            Some(&json!({"intValue": "40"}))
        );
        assert_eq!(
            attr_value(attrs, "gen_ai.usage.cache_creation.input_tokens"),
            Some(&json!({"intValue": "15"}))
        );
        assert_eq!(
            attr_value(attrs, "llm.billing_mode"),
            Some(&json!({"stringValue": "api"}))
        );
        assert_eq!(
            attr_value(attrs, "llm.caller"),
            Some(&json!({"stringValue": "scout-backend"}))
        );
        assert_eq!(
            attr_value(attrs, "llm.workload"),
            Some(&json!({"stringValue": "report-gen"}))
        );
        assert_eq!(
            attr_value(attrs, "llm.host"),
            Some(&json!({"stringValue": "karpathy"}))
        );
        assert_eq!(
            attr_value(attrs, "llm.session_id"),
            Some(&json!({"stringValue": "sess-42"}))
        );
        assert_eq!(
            attr_value(attrs, "llm.subject.kind"),
            Some(&json!({"stringValue": "discord_user"}))
        );
        assert_eq!(
            attr_value(attrs, "llm.subject.id"),
            Some(&json!({"stringValue": "998877"}))
        );
        assert_eq!(
            attr_value(attrs, "llm.cost_usd"),
            Some(&json!({"doubleValue": 0.0045}))
        );
        assert_eq!(
            attr_value(attrs, "llm.archive.bucket"),
            Some(&json!({"stringValue": "llm-archive"}))
        );
        assert_eq!(
            attr_value(attrs, "llm.archive.sha256"),
            Some(&json!({"stringValue": "abcdef0123456789"}))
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
        let payload = exporter.build_export_payload(&turn, None)?;
        let span = &payload["resourceSpans"][0]["scopeSpans"][0]["spans"][0];
        let trace_id = span["traceId"].as_str().ok_or("missing traceId")?;
        let span_id = span["spanId"].as_str().ok_or("missing spanId")?;
        assert!(is_valid_hex_id(trace_id, 32));
        assert!(is_valid_hex_id(span_id, 16));
        assert!(span.get("parentSpanId").is_none());
        Ok(())
    }
}
