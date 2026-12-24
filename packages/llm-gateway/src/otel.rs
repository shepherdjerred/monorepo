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

        for (key, val) in [
            ("llm.session_id", turn.caller.session_id.as_deref()),
            ("llm.agent_key", turn.caller.agent_key.as_deref()),
            ("llm.launch_id", turn.caller.launch_id.as_deref()),
            ("llm.hc_terminal", turn.caller.hc_terminal.as_deref()),
        ] {
            if let Some(v) = val {
                attributes.push(KeyValue::string(key, redact_text(v, &self.extra_secrets)));
            }
        }
        if let Some(subject) = turn.caller.subject.as_ref() {
            attributes.push(KeyValue::string("llm.subject.kind", &subject.kind));
            attributes.push(KeyValue::string("llm.subject.id", &subject.id));
        }
        attributes.push(KeyValue::string(
            "llm.cost_basis",
            turn.effective_cost_basis().as_str(),
        ));
        if let Some(model) = &turn.cost_basis_model {
            attributes.push(KeyValue::string("llm.cost_basis_model", model));
        }
        if let Some(cost_usd) = turn.cost_usd() {
            attributes.push(KeyValue::double("llm.cost_usd", cost_usd));
        }
        attributes.push(KeyValue::int(
            "gen_ai.usage.reasoning_tokens",
            turn.usage.reasoning_tokens,
        ));
        if let Some(ttft_ms) = turn.ttft_ms {
            attributes.push(KeyValue::int("llm.ttft_ms", ttft_ms));
        }
        if let Some(tier) = &turn.usage.service_tier {
            attributes.push(KeyValue::string("llm.service_tier", tier));
        }
        if let Some(archive_ref) = archive {
            attributes.push(KeyValue::string("llm.archive.bucket", &archive_ref.bucket));
            attributes.push(KeyValue::string("llm.archive.key", &archive_ref.key));
            attributes.push(KeyValue::string("llm.archive.sha256", &archive_ref.sha256));
        }

        let start_nanos = timestamp_to_unix_nanos(turn.started_at);
        let end_nanos = timestamp_to_unix_nanos(turn.ended_at).max(start_nanos);

        let is_error = turn.status_code >= 400;
        let status = OtlpStatus {
            code: if is_error { 2 } else { 1 },
            message: is_error.then(|| format!("HTTP {}", turn.status_code)),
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
mod tests;
