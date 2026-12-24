//! Legacy trace import: turns rows from the client-side `llm-archive` index into gateway
//! `trace_archive_index` rows plus matching `spend_events`, so the trace list and the daily
//! spend rollup cover history recorded before the gateway existed.

use crate::catalog::{ModelCatalog, PricedCost};
use crate::parsers::price_subscription_usage;
use crate::types::{
    BillingMode, CostBasis, GatewayError, NormalizedUsage, Provider, RecordedProvider,
    SpendEventDetails, SpendEventRecord, TraceArchiveRow,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

/// Most rows accepted in one import request.
pub const MAX_IMPORT_BATCH: usize = 500;

/// `POST /admin/v1/traces/import` body.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceImportRequest {
    /// Bucket the legacy `s3Key`s live in (the shared `llm-archive` bucket).
    pub archive_bucket: String,
    pub rows: Vec<LegacyTraceRow>,
}

/// One legacy archive object. The fields mirror `ArchivedSpanIndexRow` from
/// `@shepherdjerred/llm-observability/llm-traces` (unknown fields such as `responseId`,
/// `finishReason`, and `hasToolIo` are accepted and ignored), plus the object's `sha256`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyTraceRow {
    pub s3_key: String,
    pub trace_id: String,
    pub span_id: String,
    pub captured_at_ms: i64,
    pub service: String,
    pub provider: String,
    pub request_model: Option<String>,
    pub response_model: Option<String>,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_creation_tokens: u64,
    pub bytes_compressed: u64,
    pub bytes_uncompressed: u64,
    /// Lowercase hex SHA-256 of the gzipped archive object.
    pub sha256: String,
    /// `api` (default) or `subscription`.
    #[serde(default)]
    pub billing_mode: Option<BillingMode>,
    /// Overrides the catalog price when the caller already knows the turn's cost.
    #[serde(default)]
    pub cost_usd: Option<f64>,
}

/// `POST /admin/v1/traces/import` response.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TraceImportResponse {
    pub received: u64,
    pub inserted_traces: u64,
    /// Historical wire name for identities already present and left untouched.
    pub updated_traces: u64,
    pub inserted_spend_events: u64,
    /// Rows whose cost was unavailable. Their numeric compatibility value is $0.
    pub unpriced_rows: u64,
}

/// A validated row ready for the store.
pub struct PreparedImportRow {
    pub trace: TraceArchiveRow,
    pub spend: SpendEventRecord,
    pub priced: bool,
}

/// Validate one batch and convert each row. Errors name the offending row index.
pub fn prepare_import(
    request: TraceImportRequest,
    catalog: &ModelCatalog,
) -> Result<Vec<PreparedImportRow>, GatewayError> {
    if request.archive_bucket.trim().is_empty() {
        return Err(GatewayError::BadRequest(
            "archiveBucket must not be empty".to_owned(),
        ));
    }
    if request.rows.len() > MAX_IMPORT_BATCH {
        return Err(GatewayError::BadRequest(format!(
            "at most {MAX_IMPORT_BATCH} rows per import request, got {}",
            request.rows.len()
        )));
    }
    request
        .rows
        .into_iter()
        .enumerate()
        .map(|(index, row)| {
            prepare_row(&request.archive_bucket, row, catalog)
                .map_err(|reason| GatewayError::BadRequest(format!("rows[{index}]: {reason}")))
        })
        .collect()
}

fn prepare_row(
    bucket: &str,
    row: LegacyTraceRow,
    catalog: &ModelCatalog,
) -> Result<PreparedImportRow, String> {
    let trace_id = non_empty(&row.trace_id, "traceId")?;
    let span_id = non_empty(&row.span_id, "spanId")?;
    let s3_key = non_empty(&row.s3_key, "s3Key")?;
    if s3_key.starts_with('/') || s3_key.split('/').any(|part| part == "..") {
        return Err("s3Key must be a relative object key".to_owned());
    }
    let caller = non_empty(&row.service, "service")?;
    let provider = RecordedProvider::parse(&row.provider).map_err(|err| err.to_string())?;
    let sha256 = row.sha256.trim().to_ascii_lowercase();
    if sha256.len() != 64 || !sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("sha256 must be 64 hex characters".to_owned());
    }
    let started_at = DateTime::<Utc>::from_timestamp_millis(row.captured_at_ms)
        .filter(|_| row.captured_at_ms >= 0)
        .ok_or_else(|| format!("capturedAtMs {} is out of range", row.captured_at_ms))?;
    if let Some(cost) = row.cost_usd
        && (!cost.is_finite() || cost < 0.0)
    {
        return Err("costUsd must be finite and >= 0".to_owned());
    }
    let model = non_blank(row.response_model.as_deref())
        .or_else(|| non_blank(row.request_model.as_deref()))
        .unwrap_or("unknown")
        .to_owned();
    let billing_mode = row.billing_mode.unwrap_or(BillingMode::Api);
    let usage = legacy_usage(provider, &row);
    let price = match row.cost_usd {
        Some(usd) => Some(PricedCost {
            gross_usd: None,
            usd,
            basis: CostBasis::Recorded,
            basis_model: None,
            tier_rate_missing: false,
        }),
        None if billing_mode == BillingMode::Subscription => match provider {
            RecordedProvider::Active(active) => {
                price_subscription_usage(catalog, active, &model, &usage, started_at)
            }
            RecordedProvider::Retired(_) => None,
        },
        None => catalog.price_usage(&model, &usage, started_at),
    };
    let cost_usd = price.map_or(0.0, |p| p.usd);
    let cost_basis = Some(price.map_or(CostBasis::Unknown, |p| p.basis));

    let trace = TraceArchiveRow {
        trace_id: trace_id.to_owned(),
        span_id: span_id.to_owned(),
        parent_span_id: None,
        billing_mode,
        provider,
        model: model.clone(),
        caller: caller.to_owned(),
        host: "unknown".to_owned(),
        session_id: None,
        launch_id: None,
        hc_terminal: None,
        agent_key: None,
        subject_kind: None,
        subject_id: None,
        archive_bucket: bucket.trim().to_owned(),
        archive_key: s3_key.to_owned(),
        sha256,
        compressed_bytes: to_i64(row.bytes_compressed, "bytesCompressed")?,
        uncompressed_bytes: to_i64(row.bytes_uncompressed, "bytesUncompressed")?,
        input_tokens: to_i64(row.input_tokens, "inputTokens")?,
        output_tokens: to_i64(row.output_tokens, "outputTokens")?,
        cost_usd,
        cost_basis,
        cost_basis_model: price.and_then(|p| p.basis_model.map(str::to_owned)),
        status_code: 200,
        started_at,
    };
    let spend = SpendEventRecord {
        id: legacy_spend_event_id(trace_id, span_id),
        virtual_key_id: None,
        caller: caller.to_owned(),
        host: "unknown".to_owned(),
        billing_mode,
        provider,
        model,
        usage,
        cost_usd,
        cost_basis,
        status_code: 200,
        duration_ms: 0,
        created_at: started_at,
        launch_id: None,
        hc_terminal: None,
        agent_key: None,
        session_id: None,
        trace_id: Some(trace_id.to_owned()),
        details: SpendEventDetails {
            cost_basis_model: price.and_then(|p| p.basis_model.map(str::to_owned)),
            gross_catalog_cost_usd: price.and_then(|p| p.gross_usd),
            complimentary_discount_usd: price.map_or(0.0, |p| p.discount_usd()),
            fallback_count: 0,
            span_id: Some(span_id.to_owned()),
            ..SpendEventDetails::default()
        },
    };
    Ok(PreparedImportRow {
        trace,
        spend,
        priced: price.is_some(),
    })
}

/// `value` trimmed, or `None` when it is absent or blank.
fn non_blank(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|v| !v.is_empty())
}

/// Map legacy token counts onto the gateway's provider semantics: Anthropic reports cache reads
/// separately from input, while OpenAI and Gemini report cached tokens as a subset of input.
fn legacy_usage(provider: RecordedProvider, row: &LegacyTraceRow) -> NormalizedUsage {
    let mut usage = NormalizedUsage {
        input_tokens: row.input_tokens,
        output_tokens: row.output_tokens,
        cache_write_tokens: row.cache_creation_tokens,
        ..NormalizedUsage::default()
    };
    if provider == RecordedProvider::Active(Provider::Anthropic) {
        usage.cache_read_tokens = row.cache_read_tokens;
    } else {
        usage.cached_input_tokens = row.cache_read_tokens;
    }
    usage.total_tokens = usage
        .input_tokens
        .saturating_add(usage.cache_read_tokens)
        .saturating_add(usage.cache_write_tokens)
        .saturating_add(usage.output_tokens);
    usage
}

/// Stable spend event id per legacy span, so re-importing never writes a second event.
#[must_use]
pub fn legacy_spend_event_id(trace_id: &str, span_id: &str) -> Uuid {
    let digest = Sha256::new()
        .chain_update(b"llm-gateway legacy trace import\0")
        .chain_update(trace_id.as_bytes())
        .chain_update(b"\0")
        .chain_update(span_id.as_bytes())
        .finalize();
    let mut bytes = [0_u8; 16];
    bytes.copy_from_slice(&digest[..16]);
    uuid::Builder::from_custom_bytes(bytes).into_uuid()
}

fn non_empty<'a>(raw: &'a str, field: &str) -> Result<&'a str, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        Err(format!("{field} must not be empty"))
    } else {
        Ok(trimmed)
    }
}

fn to_i64(value: u64, field: &str) -> Result<i64, String> {
    i64::try_from(value).map_err(|_| format!("{field} {value} exceeds i64"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::path::PathBuf;

    fn catalog() -> Result<ModelCatalog, GatewayError> {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../llm-models/src/catalog.json");
        ModelCatalog::from_file(&path)
    }

    fn request(rows: serde_json::Value) -> Result<TraceImportRequest, serde_json::Error> {
        serde_json::from_value(json!({ "archiveBucket": "llm-archive", "rows": rows }))
    }

    fn legacy_row(provider: &str, model: &str) -> serde_json::Value {
        json!({
            "s3Key": "llm/scout/anthropic/2026/11/02/aaaa-bbbb.json.gz",
            "traceId": "0af7651916cd43dd8448eb211c80319c",
            "spanId": "b7ad6b7169203331",
            "capturedAtMs": 1_793_000_000_000_i64,
            "service": "scout",
            "provider": provider,
            "callSite": "reports.summarize",
            "requestModel": model,
            "responseModel": null,
            "responseId": "msg_1",
            "finishReason": "end_turn",
            "inputTokens": 1000,
            "outputTokens": 200,
            "cacheReadTokens": 5000,
            "cacheCreationTokens": 0,
            "hasToolIo": false,
            "bytesCompressed": 812,
            "bytesUncompressed": 4096,
            "sha256": "ab".repeat(32),
        })
    }

    #[test]
    fn maps_archived_span_index_row_and_prices_it() -> Result<(), Box<dyn std::error::Error>> {
        let rows = prepare_import(
            request(json!([legacy_row("anthropic", "claude-sonnet-4-6")]))?,
            &catalog()?,
        )?;
        let row = rows.first().ok_or("missing row")?;
        assert!(row.priced);
        assert_eq!(row.trace.provider, Provider::Anthropic.into());
        assert_eq!(row.trace.caller, "scout");
        assert_eq!(row.trace.model, "claude-sonnet-4-6");
        assert_eq!(row.trace.billing_mode, BillingMode::Api);
        assert_eq!(
            row.trace.archive_key,
            "llm/scout/anthropic/2026/11/02/aaaa-bbbb.json.gz"
        );
        assert_eq!(row.trace.started_at.timestamp_millis(), 1_793_000_000_000);
        assert_eq!(row.spend.created_at, row.trace.started_at);
        assert_eq!(row.spend.usage.cache_read_tokens, 5000);
        assert!(row.spend.cost_usd > 0.0);
        assert!((row.trace.cost_usd - row.spend.cost_usd).abs() < f64::EPSILON);
        assert_eq!(
            row.spend.id,
            legacy_spend_event_id(&row.trace.trace_id, &row.trace.span_id)
        );
        Ok(())
    }

    #[test]
    fn openai_cache_reads_are_a_subset_of_input() -> Result<(), Box<dyn std::error::Error>> {
        let rows = prepare_import(
            request(json!([legacy_row("openai", "gpt-6-luna")]))?,
            &catalog()?,
        )?;
        let row = rows.first().ok_or("missing row")?;
        assert_eq!(row.spend.usage.cached_input_tokens, 5000);
        assert_eq!(row.spend.usage.cache_read_tokens, 0);
        Ok(())
    }

    #[test]
    fn blank_response_model_falls_back_to_request_model() -> Result<(), Box<dyn std::error::Error>>
    {
        let mut row = legacy_row("openai", "gpt-6-luna");
        row["responseModel"] = json!("  ");
        let rows = prepare_import(request(json!([row]))?, &catalog()?)?;
        let row = rows.first().ok_or("missing row")?;
        assert_eq!(row.trace.model, "gpt-6-luna");
        assert!(row.priced);
        Ok(())
    }

    #[test]
    fn unknown_models_import_unpriced_and_explicit_cost_wins()
    -> Result<(), Box<dyn std::error::Error>> {
        let mut explicit = legacy_row("openai", "gpt-4o-2024-08-06");
        explicit["spanId"] = json!("c7ad6b7169203332");
        explicit["costUsd"] = json!(0.25);
        let rows = prepare_import(
            request(json!([legacy_row("openai", "gpt-4o-2024-08-06"), explicit]))?,
            &catalog()?,
        )?;
        assert!(!rows[0].priced);
        assert!(rows[0].spend.cost_usd.abs() < f64::EPSILON);
        assert!(rows[1].priced);
        assert!((rows[1].spend.cost_usd - 0.25).abs() < f64::EPSILON);
        Ok(())
    }

    #[test]
    fn rejects_bad_rows_with_their_index() -> Result<(), Box<dyn std::error::Error>> {
        let catalog = catalog()?;
        let mut bad_provider = legacy_row("openai", "gpt-6-luna");
        bad_provider["provider"] = json!("cohere");
        let err = prepare_import(
            request(json!([legacy_row("openai", "gpt-6-luna"), bad_provider]))?,
            &catalog,
        )
        .err()
        .ok_or("expected error")?;
        assert!(err.to_string().contains("rows[1]"), "{err}");

        let mut escape = legacy_row("openai", "gpt-6-luna");
        escape["s3Key"] = json!("../secrets.json.gz");
        assert!(prepare_import(request(json!([escape]))?, &catalog).is_err());

        let mut short_hash = legacy_row("openai", "gpt-6-luna");
        short_hash["sha256"] = json!("abc");
        assert!(prepare_import(request(json!([short_hash]))?, &catalog).is_err());

        let too_many: Vec<_> = (0..=MAX_IMPORT_BATCH)
            .map(|_| legacy_row("openai", "gpt-6-luna"))
            .collect();
        assert!(prepare_import(request(json!(too_many))?, &catalog).is_err());
        Ok(())
    }
}
