use crate::config::GatewayConfig;
use crate::redact::{redact_headers, redact_json, redact_text};
use crate::types::{CapturedTurn, GatewayError, GatewayStore, TraceArchiveRow};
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
            catalog_cost_usd: turn.catalog_cost_usd,
            usage: &turn.usage,
            request_headers: redact_headers(&turn.request_headers, secrets),
            response_headers: redact_headers(&turn.response_headers, secrets),
            request_body: redact_json(&turn.request_body, secrets),
            response_body: redact_json(&turn.response_body, secrets),
            started_at: turn.started_at,
            ended_at: turn.ended_at,
        };

        match serde_json::to_value(&envelope) {
            Ok(val) => redact_json(&val, secrets),
            Err(_) => Value::Object(serde_json::Map::new()),
        }
    }

    pub async fn archive_turn(
        &self,
        turn: &CapturedTurn,
    ) -> Result<ArchiveUploadResult, GatewayError> {
        let envelope = self.build_envelope(turn);
        let json_bytes = serde_json::to_vec(&envelope).map_err(|err| {
            GatewayError::Internal(format!("failed to serialize archive envelope: {err}"))
        })?;
        let uncompressed_bytes = i64::try_from(json_bytes.len()).unwrap_or(i64::MAX);

        let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(&json_bytes).map_err(|err| {
            GatewayError::Internal(format!("failed to gzip archive envelope: {err}"))
        })?;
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
            cost_basis: Some(turn.effective_cost_basis()),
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
mod tests {
    use super::*;
    use crate::types::{BillingMode, CallerContext, LlmSubject, NormalizedUsage, Provider};
    use chrono::TimeZone;
    use flate2::read::GzDecoder;
    use serde_json::json;
    use std::io::Read;

    #[test]
    fn hmac_sha256_matches_rfc4231_vector() {
        // RFC 4231 Test Case 1: key = 0x0b * 20, data = "Hi There"
        let key = [0x0b_u8; 20];
        let mac = hmac_sha256(&key, b"Hi There");
        assert_eq!(
            hex::encode(mac),
            "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
        );
    }

    fn sample_ts() -> Result<DateTime<Utc>, &'static str> {
        Utc.with_ymd_and_hms(2026, 12, 16, 6, 3, 16)
            .single()
            .ok_or("invalid timestamp")
    }

    #[test]
    fn builds_deterministic_s3_archive_key() -> Result<(), Box<dyn std::error::Error>> {
        let key = build_archive_key(
            sample_ts()?,
            "0123456789abcdef0123456789abcdef",
            "89abcdef01234567",
        );
        assert_eq!(
            key,
            "llm-archive/v1/2026/12/16/0123456789abcdef0123456789abcdef/89abcdef01234567.json.gz"
        );
        Ok(())
    }

    #[test]
    fn sigv4_canonical_request_and_signature_are_deterministic()
    -> Result<(), Box<dyn std::error::Error>> {
        let ts = sample_ts()?;
        let payload_hash = sha256_hex(b"hello-archive");
        let (_host, amz_date, date_stamp, signed_headers, canonical) = build_canonical_put_request(
            "http://seaweedfs.storage.svc.cluster.local:8333",
            "llm-archive",
            "llm-archive/v1/2026/12/16/trace1/span1.json.gz",
            &payload_hash,
            "application/gzip",
            ts,
        );
        assert_eq!(amz_date, "20261216T060316Z");
        assert_eq!(date_stamp, "20261216");
        assert_eq!(
            signed_headers,
            "content-type;host;x-amz-content-sha256;x-amz-date"
        );
        assert_eq!(
            canonical,
            format!(
                "PUT\n/llm-archive/llm-archive/v1/2026/12/16/trace1/span1.json.gz\n\ncontent-type:application/gzip\nhost:seaweedfs.storage.svc.cluster.local:8333\nx-amz-content-sha256:{payload_hash}\nx-amz-date:20261216T060316Z\n\ncontent-type;host;x-amz-content-sha256;x-amz-date\n{payload_hash}"
            )
        );

        let sign_req = S3PutSignRequest {
            endpoint: "http://seaweedfs.storage.svc.cluster.local:8333",
            bucket: "llm-archive",
            key: "llm-archive/v1/2026/12/16/trace1/span1.json.gz",
            region: "us-east-1",
            access_key: "AKIAEXAMPLE",
            secret_key: "secret-example-key",
            payload_sha256_hex: &payload_hash,
            content_type: "application/gzip",
            now: ts,
        };
        let headers = sign_s3_put_v4(&sign_req);
        let auth = headers.get("authorization").ok_or("missing auth")?;
        assert!(auth.starts_with(
            "AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE/20261216/us-east-1/s3/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature="
        ));
        assert_eq!(headers.get("x-amz-content-sha256"), Some(&payload_hash));
        assert_eq!(headers.get("x-amz-date"), Some(&"20261216T060316Z".into()));
        let headers2 = sign_s3_put_v4(&sign_req);
        assert_eq!(headers.get("authorization"), headers2.get("authorization"));
        Ok(())
    }

    #[tokio::test]
    async fn archive_turn_redacts_and_gzips_when_s3_disabled()
    -> Result<(), Box<dyn std::error::Error>> {
        let ts = sample_ts()?;
        let client = ArchiveClient::new(ArchiveConfig {
            endpoint: None,
            bucket: "llm-archive".to_owned(),
            access_key: None,
            secret_key: None,
            region: "us-east-1".to_owned(),
            extra_secrets: vec!["sk-configured-secret-999".to_owned()],
        })?;

        let req_headers = HashMap::from([
            ("authorization".to_owned(), "Bearer top-secret".to_owned()),
            ("x-request-id".to_owned(), "req-1".to_owned()),
        ]);

        let turn = CapturedTurn {
            trace_id: "0123456789abcdef0123456789abcdef".to_owned(),
            span_id: "0123456789abcdef".to_owned(),
            parent_span_id: None,
            billing_mode: BillingMode::Api,
            provider: Provider::Openai,
            model: "gpt-4o".to_owned(),
            response_model: Some("gpt-4o-2024-08-06".to_owned()),
            operation: "chat".to_owned(),
            endpoint: "/v1/chat/completions".to_owned(),
            caller: CallerContext {
                caller: "scout-backend".to_owned(),
                workload: "match-summary".to_owned(),
                host: "karpathy".to_owned(),
                session_id: Some("sess-1".to_owned()),
                launch_id: Some("lid-1".to_owned()),
                hc_terminal: Some("t16w".to_owned()),
                agent_key: Some("antigravity:a1".to_owned()),
                subject: Some(LlmSubject {
                    kind: "discord_user".to_owned(),
                    id: "123456".to_owned(),
                }),
                ..Default::default()
            },
            status_code: 200,
            duration_ms: 420,
            usage: NormalizedUsage {
                input_tokens: 10,
                output_tokens: 20,
                total_tokens: 30,
                ..Default::default()
            },
            catalog_cost_usd: Some(0.0012),
            cost_basis: None,
            cost_basis_model: None,
            request_headers: req_headers,
            response_headers: HashMap::new(),
            request_body: json!({
                "messages": [{"role": "user", "content": "leak sk-configured-secret-999"}],
                "api_key": "raw-key"
            }),
            response_body: json!({
                "choices": [{"message": {"role": "assistant", "content": "ok"}}]
            }),
            started_at: ts,
            ended_at: ts,
        };

        let envelope = client.build_envelope(&turn);
        assert_eq!(envelope["launchId"], "lid-1");
        assert_eq!(envelope["hcTerminal"], "t16w");
        assert_eq!(envelope["agentKey"], "antigravity:a1");
        assert_eq!(envelope["requestHeaders"]["authorization"], "[REDACTED]");
        assert_eq!(envelope["requestHeaders"]["x-request-id"], "req-1");
        assert_eq!(envelope["requestBody"]["api_key"], "[REDACTED]");
        assert_eq!(
            envelope["requestBody"]["messages"][0]["content"],
            "leak [REDACTED]"
        );
        let res = client.archive_turn(&turn).await?;
        assert!(!res.uploaded && res.bucket == "llm-archive" && res.sha256.len() == 64);
        assert!(res.compressed_bytes > 0 && res.uncompressed_bytes > 0);
        assert_eq!(
            res.key,
            "llm-archive/v1/2026/12/16/0123456789abcdef0123456789abcdef/0123456789abcdef.json.gz"
        );
        let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(&serde_json::to_vec(&envelope)?)?;
        let gz = encoder.finish()?;
        let mut round_trip = String::new();
        GzDecoder::new(gz.as_slice()).read_to_string(&mut round_trip)?;
        assert!(
            round_trip.contains("scout-backend")
                && !round_trip.contains("sk-configured-secret-999")
        );
        Ok(())
    }
}
