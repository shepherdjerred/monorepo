//! What the archive keeps of a turn.

use super::redact_opt;
use crate::redact::{RedactedTurn, redact_headers, redact_json, redact_text};
use chrono::{DateTime, Utc};
use flate2::Compression;
use flate2::write::GzEncoder;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::io::{BufWriter, Write};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct EnvelopeFields<'a> {
    trace_id: &'a str,
    span_id: &'a str,
    parent_span_id: Option<&'a str>,
    billing_mode: crate::types::BillingMode,
    provider: crate::types::Provider,
    model: &'a str,
    response_model: Option<&'a str>,
    operation: &'a str,
    endpoint: &'a str,
    caller: String,
    workload: String,
    host: String,
    session_id: Option<String>,
    launch_id: Option<String>,
    hc_terminal: Option<String>,
    agent_key: Option<String>,
    subject: Option<&'a crate::types::LlmSubject>,
    status_code: u16,
    duration_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    ttft_ms: Option<u64>,
    catalog_cost_usd: Option<f64>,
    usage: &'a crate::types::NormalizedUsage,
    request_headers: HashMap<String, String>,
    response_headers: HashMap<String, String>,
    started_at: DateTime<Utc>,
    ended_at: DateTime<Utc>,
}

/// What the archive keeps of a turn. Bodies can be large, so they are not copied for it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ArchiveEnvelope<'a> {
    #[serde(flatten)]
    fields: Value,
    request_body: &'a Value,
    response_body: &'a Value,
}

/// Counts what is written before it is compressed.
struct Counted<W> {
    inner: W,
    bytes: usize,
}

impl<W: Write> Write for Counted<W> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let written = self.inner.write(buf)?;
        self.bytes += written;
        Ok(written)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.inner.flush()
    }
}

impl<'a> ArchiveEnvelope<'a> {
    pub(super) fn new(
        turn: &'a RedactedTurn,
        secrets: &[String],
    ) -> Result<Self, serde_json::Error> {
        let fields = EnvelopeFields {
            trace_id: &turn.trace_id,
            span_id: &turn.span_id,
            parent_span_id: turn.parent_span_id.as_deref(),
            billing_mode: turn.billing_mode,
            provider: turn.provider,
            model: &turn.model,
            response_model: turn.response_model.as_deref(),
            operation: &turn.operation,
            endpoint: &turn.endpoint,
            caller: redact_text(&turn.caller.caller, secrets),
            workload: redact_text(&turn.caller.workload, secrets),
            host: redact_text(&turn.caller.host, secrets),
            session_id: redact_opt(turn.caller.session_id.as_deref(), secrets),
            launch_id: redact_opt(turn.caller.launch_id.as_deref(), secrets),
            hc_terminal: redact_opt(turn.caller.hc_terminal.as_deref(), secrets),
            agent_key: redact_opt(turn.caller.agent_key.as_deref(), secrets),
            subject: turn.caller.subject.as_ref(),
            status_code: turn.status_code,
            duration_ms: turn.duration_ms,
            ttft_ms: turn.ttft_ms,
            catalog_cost_usd: turn.catalog_cost_usd,
            usage: &turn.usage,
            request_headers: redact_headers(&turn.request_headers, secrets),
            response_headers: redact_headers(&turn.response_headers, secrets),
            started_at: turn.started_at,
            ended_at: turn.ended_at,
        };

        let fields = serde_json::to_value(&fields)?;
        Ok(Self {
            fields: redact_json(fields, secrets),
            request_body: &turn.request_body,
            response_body: &turn.response_body,
        })
    }

    /// Its size as JSON, and that JSON compressed, which never exists whole.
    pub(super) fn compress(&self) -> std::io::Result<(usize, Vec<u8>)> {
        let encoder = GzEncoder::new(Vec::new(), Compression::default());
        let mut json = Counted {
            inner: BufWriter::new(encoder),
            bytes: 0,
        };
        serde_json::to_writer(&mut json, self)?;
        let encoder = json.inner.into_inner()?;
        Ok((json.bytes, encoder.finish()?))
    }
}
