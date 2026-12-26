use crate::types::CapturedTurn;
use regex::Regex;
use serde_json::Value;
use std::borrow::Cow;
use std::collections::HashMap;
use std::ops::Deref;
use std::sync::LazyLock;

const REDACTED: &str = "[REDACTED]";
const MAX_WALK_DEPTH: usize = 64;
const MIN_LITERAL_SECRET_LEN: usize = 8;

static SECRET_KEY_PATTERN: LazyLock<Option<Regex>> = LazyLock::new(|| {
    Regex::new(
        r"(?i)^(?:authorization|cookie|cookies|set-cookie|x-api-key|api[_-]?key|api[_-]?token|access[_-]?key|secret(?:[_-]?(?:key|token|access[_-]?key))?|password|token|webhook[_-]?(?:url|token)?|invite[_-]?code)$",
    )
    .ok()
});

static SECRET_ASSIGNMENT_PATTERN: LazyLock<Option<Regex>> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\b(\w*(?:API[_-]?KEY|ACCESS[_-]?KEY|SECRET|PASSWORD|TOKEN|CREDENTIAL)\w*)(\s*[=:]\s*)\S+",
    )
    .ok()
});

static SECRET_JSON_PATTERN: LazyLock<Option<Regex>> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)("(?:\w*(?:API[_-]?KEY|ACCESS[_-]?KEY|SECRET|PASSWORD|TOKEN|CREDENTIAL)\w*|authorization|(?:set-)?cookies?|webhook[_-]?url|webhook|invite[_-]?code)"\s*:\s*)"(?:[^"\\]|\\.)*(?:"|\\?$)"#,
    )
    .ok()
});

static DISCORD_SENSITIVE_URL_PATTERN: LazyLock<Option<Regex>> = LazyLock::new(|| {
    Regex::new(
        r"(?i)(?:https?://)?(?:(?:canary\.|ptb\.)?discord(?:app)?\.com/(?:api/webhooks/\d+|invite)|discord\.gg)/[\w-]+",
    )
    .ok()
});

static BEARER_PATTERN: LazyLock<Option<Regex>> =
    LazyLock::new(|| Regex::new(r"Bearer\s+[\w.\-+/=]+").ok());

#[must_use]
pub fn is_secret_key(key: &str) -> bool {
    SECRET_KEY_PATTERN
        .as_ref()
        .is_some_and(|re| re.is_match(key))
}

#[must_use]
pub fn redact_text(input: &str, extra_secrets: &[String]) -> String {
    let mut out = input.to_owned();

    // Replace longer literal secrets first so shared prefixes cannot leave trailing fragments.
    let mut secrets: Vec<&str> = extra_secrets
        .iter()
        .map(String::as_str)
        .filter(|s| s.len() >= MIN_LITERAL_SECRET_LEN)
        .collect();
    secrets.sort_unstable_by_key(|b| std::cmp::Reverse(b.len()));
    secrets.dedup();

    for secret in secrets {
        if out.contains(secret) {
            out = out.replace(secret, REDACTED);
        }
    }

    out = replace_all(out, &SECRET_ASSIGNMENT_PATTERN, "${1}${2}[REDACTED]");
    out = replace_all(out, &SECRET_JSON_PATTERN, "${1}\"[REDACTED]\"");
    out = replace_all(out, &DISCORD_SENSITIVE_URL_PATTERN, REDACTED);
    replace_all(out, &BEARER_PATTERN, "Bearer [REDACTED]")
}

/// Texts can be long, so one without a match is not copied.
fn replace_all(text: String, pattern: &Option<Regex>, replacement: &str) -> String {
    let Some(pattern) = pattern else {
        return text;
    };
    match pattern.replace_all(&text, replacement) {
        Cow::Borrowed(_) => text,
        Cow::Owned(replaced) => replaced,
    }
}

/// Redact `value` in place of copying it, since bodies can be large.
#[must_use]
pub fn redact_json(mut value: Value, extra_secrets: &[String]) -> Value {
    walk_json(&mut value, extra_secrets, 0);
    value
}

/// A turn whose bodies are safe to store and send. Its other fields are not redacted yet.
#[derive(Debug)]
pub struct RedactedTurn(CapturedTurn);

impl RedactedTurn {
    #[must_use]
    pub fn new(mut turn: CapturedTurn, extra_secrets: &[String]) -> Self {
        turn.request_body = redact_json(turn.request_body, extra_secrets);
        turn.response_body = redact_json(turn.response_body, extra_secrets);
        Self(turn)
    }
}

impl Deref for RedactedTurn {
    type Target = CapturedTurn;

    fn deref(&self) -> &CapturedTurn {
        &self.0
    }
}

#[must_use]
pub fn redact_headers<S: std::hash::BuildHasher>(
    headers: &HashMap<String, String, S>,
    extra_secrets: &[String],
) -> HashMap<String, String> {
    let mut out = HashMap::with_capacity(headers.len());
    for (key, value) in headers {
        let redacted = if is_secret_key(key) {
            REDACTED.to_owned()
        } else {
            redact_text(value, extra_secrets)
        };
        out.insert(key.clone(), redacted);
    }
    out
}

fn walk_json(value: &mut Value, extra_secrets: &[String], depth: usize) {
    if depth >= MAX_WALK_DEPTH {
        *value = Value::String(REDACTED.to_owned());
        return;
    }

    match value {
        Value::Null | Value::Bool(_) | Value::Number(_) => {}
        Value::String(text) => *text = redact_text(text, extra_secrets),
        Value::Array(items) => {
            for item in items {
                walk_json(item, extra_secrets, depth + 1);
            }
        }
        Value::Object(map) => {
            for (key, inner) in map.iter_mut() {
                if is_secret_key(key) {
                    *inner = Value::String(REDACTED.to_owned());
                } else {
                    walk_json(inner, extra_secrets, depth + 1);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn patterns_compile() {
        assert!(SECRET_KEY_PATTERN.is_some());
        assert!(SECRET_ASSIGNMENT_PATTERN.is_some());
        assert!(SECRET_JSON_PATTERN.is_some());
        assert!(DISCORD_SENSITIVE_URL_PATTERN.is_some());
        assert!(BEARER_PATTERN.is_some());
    }

    #[test]
    fn redacts_secret_object_keys_case_insensitively() {
        let input = json!({
            "Authorization": "Bearer abc123",
            "x-api-key": "sk-test-1234",
            "Set-Cookie": "sid=xyz",
            "apiKey": "key-1",
            "api_token": "tok-1",
            "access_key": "ak-1",
            "secret_access_key": "sak-1",
            "password": "pw",
            "token": "t",
            "webhook_url": "https://example.com/hook",
            "invite_code": "abc",
            "model": "gpt-4o",
            "max_tokens": 512,
            "nested": {
                "cookies": "a=b",
                "username": "jerred"
            }
        });

        let redacted = redact_json(input.clone(), &[]);
        assert_eq!(redacted["Authorization"], "[REDACTED]");
        assert_eq!(redacted["x-api-key"], "[REDACTED]");
        assert_eq!(redacted["Set-Cookie"], "[REDACTED]");
        assert_eq!(redacted["apiKey"], "[REDACTED]");
        assert_eq!(redacted["api_token"], "[REDACTED]");
        assert_eq!(redacted["access_key"], "[REDACTED]");
        assert_eq!(redacted["secret_access_key"], "[REDACTED]");
        assert_eq!(redacted["password"], "[REDACTED]");
        assert_eq!(redacted["token"], "[REDACTED]");
        assert_eq!(redacted["webhook_url"], "[REDACTED]");
        assert_eq!(redacted["invite_code"], "[REDACTED]");
        assert_eq!(redacted["model"], "gpt-4o");
        assert_eq!(redacted["max_tokens"], 512);
        assert_eq!(redacted["nested"]["cookies"], "[REDACTED]");
        assert_eq!(redacted["nested"]["username"], "jerred");
    }

    #[test]
    fn redacts_text_patterns_and_configured_secrets() {
        let secrets = vec!["sk-live-secret-987654321".to_owned(), "short".to_owned()];
        let synthetic_env_line = format!("{}={}-{}\n", "OPENAI_API_KEY", "sk-proj", "123456");
        let input = format!(
            "{}{}{}",
            concat!(
                "Using key sk-live-secret-987654321 and short word short.\n",
                "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig==\n",
            ),
            synthetic_env_line,
            concat!(
                "MY_SECRET: supersecret\n",
                r#"{"access_token": "oauth-xyz", "prompt_tokens": 42}"#,
                "\n",
                "Join https://discord.gg/abc-123 or https://canary.discord.com/api/webhooks/123456/tok_789\n",
                "Or https://discord.com/invite/my-server-9\n",
            ),
        );

        let out = redact_text(&input, &secrets);
        assert!(!out.contains("sk-live-secret-987654321"));
        assert!(out.contains("short word short"));
        assert!(out.contains("Authorization: Bearer [REDACTED]"));
        assert!(out.contains("OPENAI_API_KEY=[REDACTED]"));
        assert!(out.contains("MY_SECRET: [REDACTED]"));
        assert!(out.contains(r#""access_token": "[REDACTED]""#));
        assert!(out.contains(r#""prompt_tokens": 42"#));
        assert!(!out.contains("discord.gg/abc-123"));
        assert!(!out.contains("api/webhooks/123456"));
        assert!(!out.contains("discord.com/invite/my-server-9"));
    }

    #[test]
    fn preserves_ordinary_prompts_and_discord_ids() {
        let synthetic_user_id = ["123456789", "012345678"].concat();
        let input = json!({
            "messages": [
                {
                    "role": "user",
                    "content": format!("Hello Jerred (user_id: {synthetic_user_id}, channel: #general). How do OAuth tokens work?")
                }
            ],
            "metadata": {
                "discord_user_id": synthetic_user_id,
                "username": "shepherdjerred"
            }
        });

        let redacted = redact_json(input.clone(), &[]);
        assert_eq!(redacted, input);
    }

    #[test]
    fn redacts_secret_keys_in_a_body_kept_as_text() {
        for text in [
            r#"{"Cookie": "sid=xyz""#,
            r#"{"authorization":"Basic xyz","a":1}"#,
            r#"{"webhook_url": "https://example.com/xyz"}"#,
            r#"{"invite_code":"xyz"}"#,
            r#"{"api_token":"cut off in xyz"#,
            r#"{"api_token":"cut off in xyz\"#,
        ] {
            let out = redact_text(text, &[]);
            assert!(out.contains("[REDACTED]") && !out.contains("xyz"), "{out}");
        }
        let text = r#"{"token_count":"{\"x\":1}","tokens":3}"#;
        assert!(redact_text(text, &[]).ends_with(r#","tokens":3}"#));
    }

    #[test]
    fn caps_walk_depth() {
        let mut val = json!("deep");
        for _ in 0..70 {
            val = json!({ "child": val });
        }
        let redacted = redact_json(val, &[]);
        let mut cursor = &redacted;
        for _ in 0..64 {
            cursor = &cursor["child"];
        }
        assert_eq!(cursor, &json!("[REDACTED]"));
    }
}
