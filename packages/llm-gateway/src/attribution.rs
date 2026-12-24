use crate::types::{
    BillingMode, CallerContext, CapturedTurn, CostBasis, NormalizedUsage, Provider,
    SpendEventDetails, SpendEventRecord,
};
use base64::Engine as _;
use chrono::{DateTime, Utc};
use uuid::Uuid;

const MAX_LAUNCH_ID_LEN: usize = 128;
const MAX_HC_TERMINAL_LEN: usize = 64;
const MAX_AGENT_KEY_LEN: usize = 160;

/// Caller identity parsed from HTTP CONNECT `Proxy-Authorization: Basic ...` credentials.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProxyCallerIdentity {
    pub host: String,
    pub launch_id: Option<String>,
    pub hc_terminal: Option<String>,
    pub agent_key: Option<String>,
}

/// Extract structured caller attribution from a `Proxy-Authorization` header value.
///
/// Format:
/// - Username (before `:`): caller host (e.g. `macbook`, `karpathy`, `desktop`).
/// - Password starting with `v1.`: dot-separated `k=v` tokens (`lid`, `tid`, `ak`).
///   Unknown keys (such as `cli=...`) and malformed values are ignored safely.
/// - Legacy password (`x` or empty): returns `host` with all optional fields `None`.
#[must_use]
pub fn extract_caller_identity_from_proxy_auth(header_val: &str) -> Option<ProxyCallerIdentity> {
    let (scheme, creds) = header_val
        .trim()
        .split_once(|c: char| c.is_ascii_whitespace())?;
    if !scheme.eq_ignore_ascii_case("basic") {
        return None;
    }

    let creds = creds.trim();
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(creds)
        .or_else(|_| base64::engine::general_purpose::STANDARD_NO_PAD.decode(creds))
        .ok()?;
    let text = String::from_utf8(decoded).ok()?;
    let (user_raw, pass_raw) = match text.split_once(':') {
        Some((u, p)) => (u, p),
        None => (text.as_str(), ""),
    };

    let host = user_raw.trim();
    if host.is_empty() {
        return None;
    }

    let mut identity = ProxyCallerIdentity {
        host: host.to_owned(),
        launch_id: None,
        hc_terminal: None,
        agent_key: None,
    };

    if let Some(rest) = pass_raw.trim().strip_prefix("v1.") {
        parse_v1_tokens(rest, &mut identity);
    }

    Some(identity)
}

fn parse_v1_tokens(rest: &str, identity: &mut ProxyCallerIdentity) {
    for token in rest.split('.') {
        let Some((key, raw_val)) = token.split_once('=') else {
            continue;
        };
        let Some(decoded) = percent_decode_utf8(raw_val) else {
            continue;
        };
        match key {
            "lid" if is_valid_launch_id(&decoded) => identity.launch_id = Some(decoded),
            "tid" if is_valid_hc_terminal(&decoded) => identity.hc_terminal = Some(decoded),
            "ak" if is_valid_agent_key(&decoded) => identity.agent_key = Some(decoded),
            _ => {}
        }
    }
}

fn is_safe_id_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-')
}

fn is_valid_launch_id(val: &str) -> bool {
    !val.is_empty() && val.len() <= MAX_LAUNCH_ID_LEN && val.bytes().all(is_safe_id_byte)
}

fn is_valid_hc_terminal(val: &str) -> bool {
    !val.is_empty()
        && val.len() <= MAX_HC_TERMINAL_LEN
        && val
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'_' | b':' | b'-'))
}

fn is_valid_agent_key(val: &str) -> bool {
    !val.is_empty() && val.len() <= MAX_AGENT_KEY_LEN && val.bytes().all(is_safe_id_byte)
}

fn percent_decode_utf8(raw: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = hex_nibble(bytes[i + 1])?;
            let lo = hex_nibble(bytes[i + 2])?;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

const fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// Apply proxy-level caller identity onto a parsed subscription turn without clobbering
/// fields already populated by the provider parser.
pub fn apply_proxy_caller_identity(turn: &mut CapturedTurn, identity: &ProxyCallerIdentity) {
    if turn.caller.launch_id.is_none() {
        turn.caller.launch_id = identity.launch_id.clone();
    }
    if turn.caller.hc_terminal.is_none() {
        turn.caller.hc_terminal = identity.hc_terminal.clone();
    }
    if turn.caller.agent_key.is_none() {
        turn.caller.agent_key = identity.agent_key.clone();
    }
}

/// Parameters for building a [`SpendEventRecord`] from a [`CallerContext`].
pub struct NewSpendEvent<'a> {
    pub caller: &'a CallerContext,
    pub trace_id: Option<String>,
    pub billing_mode: BillingMode,
    pub provider: Provider,
    pub model: String,
    pub usage: NormalizedUsage,
    pub cost_usd: f64,
    pub cost_basis: Option<CostBasis>,
    pub status_code: u16,
    pub duration_ms: u64,
    pub created_at: DateTime<Utc>,
}

/// Build a [`SpendEventRecord`] preserving all attribution columns from `caller`.
#[must_use]
pub fn build_spend_event(input: NewSpendEvent<'_>) -> SpendEventRecord {
    SpendEventRecord {
        id: Uuid::new_v4(),
        virtual_key_id: input.caller.virtual_key_id,
        caller: input.caller.caller.clone(),
        host: input.caller.host.clone(),
        billing_mode: input.billing_mode,
        provider: input.provider.into(),
        model: input.model,
        usage: input.usage,
        cost_usd: input.cost_usd,
        cost_basis: input.cost_basis,
        status_code: input.status_code,
        duration_ms: input.duration_ms,
        created_at: input.created_at,
        launch_id: input.caller.launch_id.clone(),
        hc_terminal: input.caller.hc_terminal.clone(),
        agent_key: input.caller.agent_key.clone(),
        session_id: input.caller.session_id.clone(),
        trace_id: input.trace_id.or_else(|| input.caller.trace_id.clone()),
        details: SpendEventDetails::default(),
    }
}

/// Build a [`SpendEventRecord`] from a [`CapturedTurn`].
#[must_use]
pub fn spend_event_from_turn(turn: &CapturedTurn) -> SpendEventRecord {
    let cost_usd = turn
        .usage
        .provider_reported_cost_usd
        .or(turn.catalog_cost_usd)
        .unwrap_or(0.0);
    let trace_id = (!turn.trace_id.trim().is_empty()).then(|| turn.trace_id.clone());
    let mut event = build_spend_event(NewSpendEvent {
        caller: &turn.caller,
        trace_id,
        billing_mode: turn.billing_mode,
        provider: turn.provider,
        model: turn.model.clone(),
        usage: turn.usage.clone(),
        cost_usd,
        cost_basis: turn.cost_basis,
        status_code: turn.status_code,
        duration_ms: turn.duration_ms,
        created_at: turn.ended_at,
    });
    event.details = turn.spend_details();
    event
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encode_basic(raw: &str) -> String {
        format!(
            "Basic {}",
            base64::engine::general_purpose::STANDARD.encode(raw)
        )
    }

    #[test]
    fn parses_v1_proxy_authorization_with_all_fields_and_ignores_unknown_keys() {
        let hdr = encode_basic(
            "macbook:v1.lid=bb646fad-ef36-4ede-b4e0-f60a2d5383e6.tid=t16w.ak=antigravity%3A7aff7171-0178.cli=antigravity",
        );
        let parsed = extract_caller_identity_from_proxy_auth(&hdr);
        assert_eq!(
            parsed,
            Some(ProxyCallerIdentity {
                host: "macbook".to_owned(),
                launch_id: Some("bb646fad-ef36-4ede-b4e0-f60a2d5383e6".to_owned()),
                hc_terminal: Some("t16w".to_owned()),
                agent_key: Some("antigravity:7aff7171-0178".to_owned()),
            })
        );
    }

    #[test]
    fn supports_unencoded_colon_and_percent_encoded_dot_in_agent_key() {
        let hdr = encode_basic("karpathy:v1.ak=claude-code:sess%2E1.tid=t9/sub:1");
        let parsed = extract_caller_identity_from_proxy_auth(&hdr);
        assert_eq!(
            parsed,
            Some(ProxyCallerIdentity {
                host: "karpathy".to_owned(),
                launch_id: None,
                hc_terminal: Some("t9/sub:1".to_owned()),
                agent_key: Some("claude-code:sess.1".to_owned()),
            })
        );
    }

    #[test]
    fn legacy_x_and_empty_password_remain_backward_compatible() {
        for raw in ["desktop:x", "desktop:", "desktop"] {
            let parsed = extract_caller_identity_from_proxy_auth(&encode_basic(raw));
            assert_eq!(
                parsed,
                Some(ProxyCallerIdentity {
                    host: "desktop".to_owned(),
                    launch_id: None,
                    hc_terminal: None,
                    agent_key: None,
                })
            );
        }
    }

    #[test]
    fn ignores_invalid_or_overlong_tokens_without_dropping_host() {
        let long_lid = "a".repeat(MAX_LAUNCH_ID_LEN + 1);
        let raw =
            format!("macbook:v1.lid={long_lid}.tid=bad$term.ak=bad%ZZ.lid=good-lid-1.ak=good:key");
        let parsed = extract_caller_identity_from_proxy_auth(&encode_basic(&raw));
        assert_eq!(
            parsed,
            Some(ProxyCallerIdentity {
                host: "macbook".to_owned(),
                launch_id: Some("good-lid-1".to_owned()),
                hc_terminal: None,
                agent_key: Some("good:key".to_owned()),
            })
        );

        let all_bad = encode_basic("macbook:v1.lid=.tid=a b.ak=foo/bar");
        assert_eq!(
            extract_caller_identity_from_proxy_auth(&all_bad),
            Some(ProxyCallerIdentity {
                host: "macbook".to_owned(),
                launch_id: None,
                hc_terminal: None,
                agent_key: None,
            })
        );
    }

    #[test]
    fn rejects_empty_host_or_non_basic_scheme() {
        assert_eq!(
            extract_caller_identity_from_proxy_auth(&encode_basic(":v1.lid=abc")),
            None
        );
        assert_eq!(
            extract_caller_identity_from_proxy_auth("Bearer some-token"),
            None
        );
        assert_eq!(
            extract_caller_identity_from_proxy_auth("Basic !!!not-base64!!!"),
            None
        );
    }
}
