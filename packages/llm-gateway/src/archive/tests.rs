use super::*;
use crate::types::{BillingMode, CallerContext, LlmSubject, NormalizedUsage, Provider};
use chrono::TimeZone;
use flate2::read::GzDecoder;
use serde_json::{Value, json};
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
async fn archive_turn_redacts_and_gzips_when_s3_disabled() -> Result<(), Box<dyn std::error::Error>>
{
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
        ttft_ms: None,
        catalog_cost_usd: Some(0.0012),
        gross_catalog_cost_usd: None,
        complimentary_discount_usd: 0.0,
        cost_basis: None,
        cost_basis_model: None,
        fallback_count: 0,
        tier_rate_missing: false,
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

    let turn = client.redact(turn);
    let envelope =
        serde_json::to_value(ArchiveEnvelope::new(&turn, &client.config.extra_secrets)?)?;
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
    let (bytes, gz) = ArchiveEnvelope::new(&turn, &client.config.extra_secrets)?.compress()?;
    let mut round_trip = String::new();
    GzDecoder::new(gz.as_slice()).read_to_string(&mut round_trip)?;
    assert_eq!(round_trip.len(), bytes);
    assert_eq!(serde_json::from_str::<Value>(&round_trip)?, envelope);
    assert!(
        round_trip.contains("scout-backend") && !round_trip.contains("sk-configured-secret-999")
    );
    Ok(())
}
