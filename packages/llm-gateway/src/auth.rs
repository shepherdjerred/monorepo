use crate::types::{CallerContext, GatewayError, GatewayStore, LlmSubject, VirtualKeyRecord};
use http::HeaderMap;
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use uuid::Uuid;

/// Attribution and authentication headers extracted from an incoming HTTP request.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ExtractedAuthHeaders {
    pub virtual_key: Option<String>,
    pub trace_id: Option<String>,
    pub parent_span_id: Option<String>,
    pub subject: Option<LlmSubject>,
    pub caller: Option<String>,
    pub workload: Option<String>,
    pub host: Option<String>,
    pub session_id: Option<String>,
    pub launch_id: Option<String>,
    pub hc_terminal: Option<String>,
    pub agent_key: Option<String>,
}

impl ExtractedAuthHeaders {
    /// Extract virtual key and attribution headers from an HTTP header map.
    #[must_use]
    pub fn from_headers(headers: &HeaderMap) -> Self {
        let virtual_key = extract_bearer_token(headers)
            .or_else(|| header_str(headers, "x-api-key"))
            .or_else(|| header_str(headers, "x-goog-api-key"));

        let (trace_id, parent_span_id) = header_str(headers, "traceparent")
            .and_then(|raw| parse_traceparent(&raw))
            .map_or((None, None), |(t, s)| (Some(t), Some(s)));

        let subject = match (
            header_str(headers, "x-llm-subject-kind"),
            header_str(headers, "x-llm-subject-id"),
        ) {
            (Some(kind), Some(id)) => Some(LlmSubject { kind, id }),
            _ => None,
        };

        Self {
            virtual_key,
            trace_id,
            parent_span_id,
            subject,
            caller: header_str(headers, "x-llm-caller"),
            workload: header_str(headers, "x-llm-workload"),
            host: header_str(headers, "x-llm-host"),
            session_id: header_str(headers, "x-llm-session-id"),
            launch_id: header_str(headers, "x-llm-launch-id"),
            hc_terminal: header_str(headers, "x-hc-terminal"),
            agent_key: header_str(headers, "x-agent-key"),
        }
    }

    /// Build a [`CallerContext`] combining extracted headers with the authenticated [`VirtualKeyRecord`].
    #[must_use]
    pub fn into_caller_context(&self, key: &VirtualKeyRecord) -> CallerContext {
        CallerContext {
            virtual_key_id: Some(key.id),
            caller: self.caller.clone().unwrap_or_else(|| key.name.clone()),
            workload: self
                .workload
                .clone()
                .unwrap_or_else(|| key.workload.clone()),
            host: self.host.clone().unwrap_or_else(|| "unknown".to_owned()),
            session_id: self.session_id.clone(),
            launch_id: self.launch_id.clone(),
            hc_terminal: self.hc_terminal.clone(),
            agent_key: self.agent_key.clone(),
            trace_id: self.trace_id.clone(),
            parent_span_id: self.parent_span_id.clone(),
            subject: self.subject.clone(),
        }
    }
}

/// Generate a new virtual key: `(plaintext_key "gw_<8hex>_<24hex>", key_prefix, sha256_hex)`.
#[must_use]
pub fn generate_virtual_key() -> (String, String, String) {
    let prefix_source = Uuid::new_v4().simple().to_string();
    let secret_source = Uuid::new_v4().simple().to_string();
    let prefix_hex = &prefix_source[..8];
    let secret_hex = &secret_source[..24];
    let key_prefix = format!("gw_{prefix_hex}");
    let plaintext = format!("{key_prefix}_{secret_hex}");
    let key_hash = hash_key(&plaintext);
    (plaintext, key_prefix, key_hash)
}

/// Compute lowercase hex-encoded SHA-256 hash of a raw key or secret.
#[must_use]
pub fn hash_key(raw: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(raw.as_bytes());
    hex::encode(hasher.finalize())
}

/// Constant-time equality comparison for strings using `subtle::ConstantTimeEq`.
#[must_use]
pub fn constant_time_eq(a: &str, b: &str) -> bool {
    let a_bytes = a.as_bytes();
    let b_bytes = b.as_bytes();
    if a_bytes.len() != b_bytes.len() {
        return false;
    }
    bool::from(a_bytes.ct_eq(b_bytes))
}

/// Verify a plaintext virtual key against its expected SHA-256 hex digest in constant time.
#[must_use]
pub fn verify_key_hash(raw_key: &str, expected_hash_hex: &str) -> bool {
    let computed = hash_key(raw_key);
    constant_time_eq(&computed, expected_hash_hex)
}

/// Verify an admin `Authorization: Bearer <token>` header against `GatewayConfig.admin_token`.
pub fn verify_admin_token(
    headers: &HeaderMap,
    expected_token: Option<&str>,
) -> Result<(), GatewayError> {
    let expected = expected_token
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| GatewayError::Unauthorized("admin token not configured".to_owned()))?;

    let provided = extract_bearer_token(headers)
        .ok_or_else(|| GatewayError::Unauthorized("missing admin bearer token".to_owned()))?;

    if !constant_time_eq(&provided, expected) {
        return Err(GatewayError::Unauthorized(
            "invalid admin bearer token".to_owned(),
        ));
    }

    Ok(())
}

/// Extract and authenticate a caller's virtual key against the backing [`GatewayStore`].
pub async fn authenticate_virtual_key(
    store: &dyn GatewayStore,
    headers: &HeaderMap,
) -> Result<(VirtualKeyRecord, ExtractedAuthHeaders), GatewayError> {
    let extracted = ExtractedAuthHeaders::from_headers(headers);
    let raw_key = extracted
        .virtual_key
        .as_deref()
        .ok_or_else(|| GatewayError::Unauthorized("missing virtual API key".to_owned()))?;

    let digest = hash_key(raw_key);
    let record = store
        .find_virtual_key_by_hash(&digest)
        .await?
        .ok_or_else(|| GatewayError::Unauthorized("invalid virtual API key".to_owned()))?;

    if !record.accepts_hash(&digest) {
        return Err(GatewayError::Unauthorized(
            "invalid virtual API key".to_owned(),
        ));
    }
    let minute_ago = chrono::Utc::now() - chrono::Duration::minutes(1);
    if record.last_used_at.is_none_or(|used| used < minute_ago)
        && let Err(err) = store.touch_virtual_key(record.id).await
    {
        tracing::warn!(error = %err, "failed to record virtual key use");
    }

    Ok((record, extracted))
}

/// Parse a W3C `traceparent` header into `(trace_id, parent_span_id)`.
#[must_use]
pub fn parse_traceparent(raw: &str) -> Option<(String, String)> {
    let parts: Vec<&str> = raw.trim().split('-').collect();
    if parts.len() != 4 {
        return None;
    }
    let version = parts[0];
    let trace_id = parts[1];
    let span_id = parts[2];
    let flags = parts[3];

    if version.len() != 2
        || version.eq_ignore_ascii_case("ff")
        || !is_hex(version)
        || trace_id.len() != 32
        || !is_hex(trace_id)
        || trace_id.bytes().all(|b| b == b'0')
        || span_id.len() != 16
        || !is_hex(span_id)
        || span_id.bytes().all(|b| b == b'0')
        || flags.len() != 2
        || !is_hex(flags)
    {
        return None;
    }

    Some((trace_id.to_ascii_lowercase(), span_id.to_ascii_lowercase()))
}

fn is_hex(s: &str) -> bool {
    s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn header_str(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

pub(crate) fn extract_bearer_token(headers: &HeaderMap) -> Option<String> {
    let raw = header_str(headers, "authorization")?;
    let (scheme, token) = raw.split_once(' ')?;
    if !scheme.eq_ignore_ascii_case("bearer") {
        return None;
    }
    let trimmed = token.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::MemoryStore;
    use crate::types::CreateVirtualKeyInput;
    use http::HeaderValue;

    #[test]
    fn generates_valid_virtual_key_and_verifies_hash() {
        let (plaintext, prefix, digest) = generate_virtual_key();
        assert!(plaintext.starts_with(&format!("{prefix}_")));
        assert_eq!(prefix.len(), 11); // "gw_" + 8 hex
        assert_eq!(plaintext.len(), 3 + 8 + 1 + 24);
        assert_eq!(digest.len(), 64);
        assert!(verify_key_hash(&plaintext, &digest));
        assert!(!verify_key_hash("gw_00000000_wrong", &digest));
    }

    #[test]
    fn extracts_keys_and_attribution_headers() -> Result<(), Box<dyn std::error::Error>> {
        let mut headers = HeaderMap::new();
        headers.insert(
            "x-api-key",
            HeaderValue::from_str("gw_12345678_abcdefabcdefabcdefabcdef")?,
        );
        headers.insert(
            "traceparent",
            HeaderValue::from_str("00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01")?,
        );
        headers.insert("x-llm-subject-kind", HeaderValue::from_str("discord_user")?);
        headers.insert("x-llm-subject-id", HeaderValue::from_str("998877")?);
        headers.insert("x-llm-workload", HeaderValue::from_str("scout")?);
        headers.insert("x-llm-host", HeaderValue::from_str("karpathy")?);
        headers.insert("x-llm-session-id", HeaderValue::from_str("sess-42")?);
        headers.insert("x-llm-launch-id", HeaderValue::from_str("launch-99")?);
        headers.insert("x-hc-terminal", HeaderValue::from_str("t16w")?);
        headers.insert("x-llm-caller", HeaderValue::from_str("storm-brain")?);
        headers.insert("x-agent-key", HeaderValue::from_str("agent-alpha")?);

        let extracted = ExtractedAuthHeaders::from_headers(&headers);
        assert_eq!(extracted.caller.as_deref(), Some("storm-brain"));
        assert_eq!(
            extracted.virtual_key.as_deref(),
            Some("gw_12345678_abcdefabcdefabcdefabcdef")
        );
        assert_eq!(
            extracted.trace_id.as_deref(),
            Some("4bf92f3577b34da6a3ce929d0e0e4736")
        );
        assert_eq!(
            extracted.parent_span_id.as_deref(),
            Some("00f067aa0ba902b7")
        );
        assert_eq!(
            extracted.subject,
            Some(LlmSubject {
                kind: "discord_user".to_owned(),
                id: "998877".to_owned()
            })
        );
        assert_eq!(extracted.workload.as_deref(), Some("scout"));
        assert_eq!(extracted.host.as_deref(), Some("karpathy"));
        assert_eq!(extracted.session_id.as_deref(), Some("sess-42"));
        assert_eq!(extracted.launch_id.as_deref(), Some("launch-99"));
        assert_eq!(extracted.hc_terminal.as_deref(), Some("t16w"));
        assert_eq!(extracted.agent_key.as_deref(), Some("agent-alpha"));

        let mut goog_headers = HeaderMap::new();
        goog_headers.insert(
            "x-goog-api-key",
            HeaderValue::from_str("gw_aaaaaaaa_bbbbbbbbbbbbbbbbbbbbbbbb")?,
        );
        assert_eq!(
            ExtractedAuthHeaders::from_headers(&goog_headers)
                .virtual_key
                .as_deref(),
            Some("gw_aaaaaaaa_bbbbbbbbbbbbbbbbbbbbbbbb")
        );

        Ok(())
    }

    #[test]
    fn verifies_admin_bearer_token() -> Result<(), Box<dyn std::error::Error>> {
        let mut headers = HeaderMap::new();
        headers.insert("authorization", HeaderValue::from_str("Bearer secret-123")?);

        verify_admin_token(&headers, Some("secret-123"))?;
        assert!(verify_admin_token(&headers, Some("wrong-token")).is_err());
        assert!(verify_admin_token(&headers, None).is_err());
        Ok(())
    }

    #[tokio::test]
    async fn authenticates_against_store() -> Result<(), Box<dyn std::error::Error>> {
        let store = MemoryStore::new();
        let (plaintext, prefix, digest) = generate_virtual_key();
        store
            .create_virtual_key(
                CreateVirtualKeyInput {
                    name: "svc-a".to_owned(),
                    workload: "worker".to_owned(),
                    owner: "jerred".to_owned(),
                    allowed_providers: vec![],
                    allowed_models: vec![],
                    rpm_limit: None,
                    tpm_limit: None,
                    expires_at: None,
                    ..Default::default()
                },
                prefix,
                digest,
            )
            .await?;

        let mut headers = HeaderMap::new();
        headers.insert(
            "authorization",
            HeaderValue::from_str(&format!("Bearer {plaintext}"))?,
        );
        let (record, _extracted) = authenticate_virtual_key(&store, &headers).await?;
        assert_eq!(record.name, "svc-a");

        let mut bad_headers = HeaderMap::new();
        bad_headers.insert("authorization", HeaderValue::from_str("Bearer gw_bad_key")?);
        assert!(matches!(
            authenticate_virtual_key(&store, &bad_headers).await,
            Err(GatewayError::Unauthorized(_))
        ));
        Ok(())
    }
}
