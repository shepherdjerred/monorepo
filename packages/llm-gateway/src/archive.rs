use crate::config::GatewayConfig;
use crate::redact::{redact_headers, redact_json, redact_text};
use crate::types::{CapturedTurn, CostBasis, GatewayError, GatewayStore, TraceArchiveRow};
use chrono::{DateTime, Utc};
use flate2::Compression;
use flate2::write::GzEncoder;
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::Write;
use std::time::Duration;

const S3_CONTENT_TYPE: &str = "application/gzip";
const S3_TIMEOUT_SECS: u64 = 30;

#[derive(Debug, Clone)]
pub struct ArchiveConfig {
    pub endpoint: Option<String>,
    pub bucket: String,
    pub access_key: Option<String>,
    pub secret_key: Option<String>,
    pub region: String,
    pub extra_secrets: Vec<String>,
}

impl ArchiveConfig {
    #[must_use]
    pub fn from_gateway_config(config: &GatewayConfig) -> Self {
        Self {
            endpoint: config.seaweedfs_endpoint.clone(),
            bucket: config.seaweedfs_bucket.clone(),
            access_key: config.seaweedfs_access_key.clone(),
            secret_key: config.seaweedfs_secret_key.clone(),
            region: config.seaweedfs_region.clone(),
            extra_secrets: config.configured_secret_values(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArchiveUploadResult {
    pub bucket: String,
    pub key: String,
    pub sha256: String,
    pub compressed_bytes: i64,
    pub uncompressed_bytes: i64,
    pub uploaded: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ArchiveEnvelope<'a> {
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
    request_body: Value,
    response_body: Value,
    started_at: DateTime<Utc>,
    ended_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub struct ArchiveClient {
    config: ArchiveConfig,
    client: reqwest::Client,
}

impl ArchiveClient {
    pub fn from_config(config: &GatewayConfig) -> Result<Self, GatewayError> {
        Self::new(ArchiveConfig::from_gateway_config(config))
    }

    pub fn new(config: ArchiveConfig) -> Result<Self, GatewayError> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(S3_TIMEOUT_SECS))
            .build()
            .map_err(|err| {
                GatewayError::Internal(format!("failed to build S3 HTTP client: {err}"))
            })?;
        Ok(Self { config, client })
    }

    #[must_use]
    pub fn with_client(config: ArchiveConfig, client: reqwest::Client) -> Self {
        Self { config, client }
    }

    #[must_use]
    pub fn bucket(&self) -> &str {
        &self.config.bucket
    }

    fn s3_credentials(&self) -> Option<(&str, &str, &str)> {
        let endpoint = self.config.endpoint.as_deref()?.trim();
        let access_key = self.config.access_key.as_deref()?.trim();
        let secret_key = self.config.secret_key.as_deref()?.trim();
        if endpoint.is_empty() || access_key.is_empty() || secret_key.is_empty() {
            None
        } else {
            Some((endpoint, access_key, secret_key))
        }
    }

    #[must_use]
    pub fn is_s3_configured(&self) -> bool {
        self.s3_credentials().is_some()
    }

    #[must_use]
    pub fn build_envelope(&self, turn: &CapturedTurn) -> Value {
        let secrets = &self.config.extra_secrets;
        let envelope = ArchiveEnvelope {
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
            request_body: Value::Null,
            response_body: Value::Null,
            started_at: turn.started_at,
            ended_at: turn.ended_at,
        };

        let mut envelope = match serde_json::to_value(&envelope) {
            Ok(val) => redact_json(&val, secrets),
            Err(_) => Value::Object(serde_json::Map::new()),
        };
        // Bodies can be large, so they are copied only once.
        for (field, body) in [
            ("requestBody", &turn.request_body),
            ("responseBody", &turn.response_body),
        ] {
            envelope[field] = redact_json(body, secrets);
        }
        envelope
    }

    pub async fn archive_turn(
        &self,
        turn: &CapturedTurn,
    ) -> Result<ArchiveUploadResult, GatewayError> {
        let envelope = self.build_envelope(turn);
        let json_bytes = serde_json::to_vec(&envelope).map_err(|err| {
            GatewayError::Internal(format!("failed to serialize archive envelope: {err}"))
        })?;
        drop(envelope);
        let uncompressed_bytes = i64::try_from(json_bytes.len()).unwrap_or(i64::MAX);

        let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(&json_bytes).map_err(|err| {
            GatewayError::Internal(format!("failed to gzip archive envelope: {err}"))
        })?;
        drop(json_bytes);
        let compressed = encoder.finish().map_err(|err| {
            GatewayError::Internal(format!("failed to finish gzip archive envelope: {err}"))
        })?;
        let compressed_bytes = i64::try_from(compressed.len()).unwrap_or(i64::MAX);
        let sha256 = sha256_hex(&compressed);
        let key = build_archive_key(turn.started_at, &turn.trace_id, &turn.span_id);

        let uploaded = if let Some((endpoint, access_key, secret_key)) = self.s3_credentials() {
            let signed_headers = sign_s3_put_v4(&S3PutSignRequest {
                endpoint,
                bucket: &self.config.bucket,
                key: &key,
                region: &self.config.region,
                access_key,
                secret_key,
                payload_sha256_hex: &sha256,
                content_type: S3_CONTENT_TYPE,
                now: Utc::now(),
            });
            let url = build_s3_object_url(endpoint, &self.config.bucket, &key);
            let mut req = self.client.put(&url).body(compressed);
            for (name, value) in &signed_headers {
                if name != "host" {
                    req = req.header(name.as_str(), value.as_str());
                }
            }
            let resp = req.send().await.map_err(|err| {
                GatewayError::Storage(format!("SeaweedFS archive PUT failed: {err}"))
            })?;
            if !resp.status().is_success() {
                let status = resp.status();
                let body = resp.text().await.unwrap_or_default();
                return Err(GatewayError::Storage(format!(
                    "SeaweedFS archive PUT returned {status}: {body}"
                )));
            }
            true
        } else {
            false
        };

        Ok(ArchiveUploadResult {
            bucket: self.config.bucket.clone(),
            key,
            sha256,
            compressed_bytes,
            uncompressed_bytes,
            uploaded,
        })
    }

    pub async fn archive_and_record(
        &self,
        turn: &CapturedTurn,
        store: &dyn GatewayStore,
    ) -> Result<ArchiveUploadResult, GatewayError> {
        let result = self.archive_turn(turn).await?;
        let row = TraceArchiveRow {
            trace_id: turn.trace_id.clone(),
            span_id: turn.span_id.clone(),
            parent_span_id: turn.parent_span_id.clone(),
            billing_mode: turn.billing_mode,
            provider: turn.provider.into(),
            model: turn.model.clone(),
            caller: redact_text(&turn.caller.caller, &self.config.extra_secrets),
            host: redact_text(&turn.caller.host, &self.config.extra_secrets),
            session_id: redact_opt(
                turn.caller.session_id.as_deref(),
                &self.config.extra_secrets,
            ),
            launch_id: redact_opt(turn.caller.launch_id.as_deref(), &self.config.extra_secrets),
            hc_terminal: redact_opt(
                turn.caller.hc_terminal.as_deref(),
                &self.config.extra_secrets,
            ),
            agent_key: redact_opt(turn.caller.agent_key.as_deref(), &self.config.extra_secrets),
            subject_kind: turn.caller.subject.as_ref().map(|s| s.kind.clone()),
            subject_id: turn.caller.subject.as_ref().map(|s| s.id.clone()),
            archive_bucket: result.bucket.clone(),
            archive_key: result.key.clone(),
            sha256: result.sha256.clone(),
            compressed_bytes: result.compressed_bytes,
            uncompressed_bytes: result.uncompressed_bytes,
            input_tokens: i64::try_from(turn.usage.input_tokens).unwrap_or(i64::MAX),
            output_tokens: i64::try_from(turn.usage.output_tokens).unwrap_or(i64::MAX),
            cost_usd: turn.cost_usd().unwrap_or(0.0),
            // Readers of the trace index accept only the bases that existed before
            // `not_applicable`, so such a turn is indexed without one.
            cost_basis: Some(turn.effective_cost_basis())
                .filter(|basis| *basis != CostBasis::NotApplicable),
            cost_basis_model: turn.cost_basis_model.clone(),
            status_code: i32::from(turn.status_code),
            started_at: turn.started_at,
        };
        store.record_trace_archive(row).await.map(|()| result)
    }
}

fn redact_opt(val: Option<&str>, secrets: &[String]) -> Option<String> {
    val.map(|s| redact_text(s, secrets))
}

#[must_use]
pub fn build_archive_key(started_at: DateTime<Utc>, trace_id: &str, span_id: &str) -> String {
    let date_path = started_at.format("%Y/%m/%d");
    let clean_trace = trace_id.trim_matches('/');
    let clean_span = span_id.trim_matches('/');
    format!("llm-archive/v1/{date_path}/{clean_trace}/{clean_span}.json.gz")
}

#[must_use]
pub fn build_s3_object_url(endpoint: &str, bucket: &str, key: &str) -> String {
    let base = endpoint.trim_end_matches('/');
    let clean_bucket = bucket.trim_matches('/');
    let clean_key = uri_encode_path(key.trim_start_matches('/'));
    format!("{base}/{clean_bucket}/{clean_key}")
}

#[must_use]
pub fn build_canonical_put_request(
    endpoint: &str,
    bucket: &str,
    key: &str,
    payload_sha256_hex: &str,
    content_type: &str,
    now: DateTime<Utc>,
) -> (String, String, String, String, String) {
    let (host_header, base_path) = parse_endpoint_host_and_path(endpoint);
    let clean_bucket = uri_encode_path(bucket.trim_matches('/'));
    let clean_key = uri_encode_path(key.trim_start_matches('/'));
    let canonical_uri = if base_path.is_empty() {
        format!("/{clean_bucket}/{clean_key}")
    } else {
        let encoded_base = uri_encode_path(base_path.trim_matches('/'));
        format!("/{encoded_base}/{clean_bucket}/{clean_key}")
    };

    let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
    let date_stamp = now.format("%Y%m%d").to_string();
    let signed_headers = "content-type;host;x-amz-content-sha256;x-amz-date";

    let canonical_headers = format!(
        "content-type:{}\nhost:{}\nx-amz-content-sha256:{}\nx-amz-date:{}\n",
        content_type.trim(),
        host_header.trim(),
        payload_sha256_hex.trim(),
        amz_date,
    );

    let canonical_request = format!(
        "PUT\n{canonical_uri}\n\n{canonical_headers}\n{signed_headers}\n{}",
        payload_sha256_hex.trim()
    );

    (
        host_header,
        amz_date,
        date_stamp,
        signed_headers.to_owned(),
        canonical_request,
    )
}

/// Parameters for computing AWS Signature Version 4 headers for an S3 `PUT` request.
#[derive(Debug, Clone, Copy)]
pub struct S3PutSignRequest<'a> {
    pub endpoint: &'a str,
    pub bucket: &'a str,
    pub key: &'a str,
    pub region: &'a str,
    pub access_key: &'a str,
    pub secret_key: &'a str,
    pub payload_sha256_hex: &'a str,
    pub content_type: &'a str,
    pub now: DateTime<Utc>,
}

#[must_use]
pub fn sign_s3_put_v4(req: &S3PutSignRequest<'_>) -> HashMap<String, String> {
    let (host_header, amz_date, date_stamp, signed_headers, canonical_request) =
        build_canonical_put_request(
            req.endpoint,
            req.bucket,
            req.key,
            req.payload_sha256_hex,
            req.content_type,
            req.now,
        );

    let credential_scope = format!("{date_stamp}/{}/s3/aws4_request", req.region);
    let canonical_hash = sha256_hex(canonical_request.as_bytes());
    let string_to_sign =
        format!("AWS4-HMAC-SHA256\n{amz_date}\n{credential_scope}\n{canonical_hash}");

    let k_secret = format!("AWS4{}", req.secret_key);
    let k_date = hmac_sha256(k_secret.as_bytes(), date_stamp.as_bytes());
    let k_region = hmac_sha256(&k_date, req.region.as_bytes());
    let k_service = hmac_sha256(&k_region, b"s3");
    let k_signing = hmac_sha256(&k_service, b"aws4_request");
    let signature = hex::encode(hmac_sha256(&k_signing, string_to_sign.as_bytes()));

    let authorization = format!(
        "AWS4-HMAC-SHA256 Credential={}/{credential_scope}, SignedHeaders={signed_headers}, Signature={signature}",
        req.access_key,
    );

    let mut headers = HashMap::new();
    headers.insert("host".to_owned(), host_header);
    headers.insert("content-type".to_owned(), req.content_type.to_owned());
    headers.insert(
        "x-amz-content-sha256".to_owned(),
        req.payload_sha256_hex.to_owned(),
    );
    headers.insert("x-amz-date".to_owned(), amz_date);
    headers.insert("authorization".to_owned(), authorization);
    headers
}

fn parse_endpoint_host_and_path(endpoint: &str) -> (String, String) {
    let without_scheme = endpoint
        .trim()
        .strip_prefix("https://")
        .or_else(|| endpoint.trim().strip_prefix("http://"))
        .unwrap_or_else(|| endpoint.trim());
    match without_scheme.split_once('/') {
        Some((host, path)) => (host.to_owned(), path.trim_matches('/').to_owned()),
        None => (without_scheme.to_owned(), String::new()),
    }
}

fn uri_encode_path(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for byte in path.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' => {
                out.push(char::from(byte));
            }
            other => {
                out.push('%');
                let hi = (other >> 4) & 0x0f;
                let lo = other & 0x0f;
                out.push(hex_upper_digit(hi));
                out.push(hex_upper_digit(lo));
            }
        }
    }
    out
}

const fn hex_upper_digit(nibble: u8) -> char {
    match nibble {
        0..=9 => (b'0' + nibble) as char,
        10..=15 => (b'A' + (nibble - 10)) as char,
        _ => '0',
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    const BLOCK_SIZE: usize = 64;
    let mut k_block = [0_u8; BLOCK_SIZE];
    if key.len() > BLOCK_SIZE {
        let hashed = Sha256::digest(key);
        k_block[..hashed.len()].copy_from_slice(&hashed);
    } else {
        k_block[..key.len()].copy_from_slice(key);
    }

    let mut inner_pad = [0x36_u8; BLOCK_SIZE];
    let mut outer_pad = [0x5c_u8; BLOCK_SIZE];
    for (idx, byte) in k_block.iter().enumerate() {
        inner_pad[idx] ^= *byte;
        outer_pad[idx] ^= *byte;
    }

    let mut inner_hasher = Sha256::new();
    inner_hasher.update(inner_pad);
    inner_hasher.update(data);
    let inner_digest = inner_hasher.finalize();

    let mut outer_hasher = Sha256::new();
    outer_hasher.update(outer_pad);
    outer_hasher.update(inner_digest);
    outer_hasher.finalize().into()
}

#[cfg(test)]
mod tests;
