//! Shared first-party Errors client helpers targeting the Sentry-envelope
//! protocol at `https://logging.sjer.red` (public) and
//! `http://errors-ingest.errors.svc.cluster.local:7371` (in-cluster).

use std::fmt;

/// Canonical public ingest host for first-party Errors.
pub const PUBLIC_INGEST_HOST: &str = "logging.sjer.red";

/// Error returned when a DSN string is malformed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DsnError(&'static str);

impl fmt::Display for DsnError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.0)
    }
}

impl std::error::Error for DsnError {}

/// Parsed Sentry-compatible Errors DSN (`<scheme>://<public_key>@<host>[:<port>]/<project_id>`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedDsn {
    pub scheme: String,
    pub public_key: String,
    pub host: String,
    pub port: Option<u16>,
    pub project_id: String,
}

impl ParsedDsn {
    /// Parse and strictly validate a DSN (rejecting passwords, queries, fragments,
    /// and non-numeric project IDs).
    pub fn parse(raw: &str) -> Result<Self, DsnError> {
        let trimmed = raw.trim();
        let (scheme, rest) = trimmed
            .split_once("://")
            .ok_or(DsnError("DSN missing scheme"))?;
        if scheme != "http" && scheme != "https" {
            return Err(DsnError("DSN scheme must be http or https"));
        }
        if rest.contains('?') || rest.contains('#') {
            return Err(DsnError("DSN must not contain query or fragment"));
        }
        let (authority, path) = rest
            .split_once('/')
            .ok_or(DsnError("DSN missing project path"))?;
        let (userinfo, host_port) = authority
            .split_once('@')
            .ok_or(DsnError("DSN missing public key"))?;
        if userinfo.is_empty() || userinfo.contains(':') {
            return Err(DsnError(
                "DSN public key must be non-empty without password",
            ));
        }
        let (host, port) = if let Some(rest_after_open) = host_port.strip_prefix('[') {
            let (ipv6_host, suffix) = rest_after_open
                .split_once(']')
                .ok_or(DsnError("DSN IPv6 host missing closing bracket"))?;
            if ipv6_host.is_empty() {
                return Err(DsnError("DSN host is empty"));
            }
            let bracketed = &host_port[..=ipv6_host.len() + 1];
            if suffix.is_empty() {
                (bracketed, None)
            } else if let Some(p) = suffix.strip_prefix(':') {
                let parsed_port = p
                    .parse::<u16>()
                    .map_err(|_| DsnError("DSN port is invalid"))?;
                (bracketed, Some(parsed_port))
            } else {
                return Err(DsnError(
                    "DSN host has unexpected suffix after IPv6 address",
                ));
            }
        } else if let Some((h, p)) = host_port.rsplit_once(':') {
            if h.contains(':') {
                return Err(DsnError("DSN IPv6 host must be bracketed"));
            }
            let parsed_port = p
                .parse::<u16>()
                .map_err(|_| DsnError("DSN port is invalid"))?;
            (h, Some(parsed_port))
        } else {
            (host_port, None)
        };
        if host.is_empty() {
            return Err(DsnError("DSN host is empty"));
        }
        let project_id = path.trim_matches('/');
        if project_id.is_empty() || !project_id.bytes().all(|b| b.is_ascii_digit()) {
            return Err(DsnError("DSN project ID must be numeric"));
        }
        Ok(Self {
            scheme: scheme.to_owned(),
            public_key: userinfo.to_owned(),
            host: host.to_owned(),
            port,
            project_id: project_id.to_owned(),
        })
    }

    fn origin(&self) -> String {
        match self.port {
            Some(port) => format!("{}://{}:{port}", self.scheme, self.host),
            None => format!("{}://{}", self.scheme, self.host),
        }
    }

    /// Sentry envelope ingest endpoint (`/api/<project_id>/envelope/`).
    #[must_use]
    pub fn envelope_url(&self) -> String {
        format!("{}/api/{}/envelope/", self.origin(), self.project_id)
    }

    /// Sentry legacy store endpoint (`/api/<project_id>/store/`).
    #[must_use]
    pub fn store_url(&self) -> String {
        format!("{}/api/{}/store/", self.origin(), self.project_id)
    }

    /// `X-Sentry-Auth` header value for HTTP envelope/store requests.
    #[must_use]
    pub fn sentry_auth_header(&self, client: &str) -> String {
        format!(
            "Sentry sentry_version=7, sentry_key={}, sentry_client={client}",
            self.public_key
        )
    }
}

/// Resolve the DSN from `ERRORS_DSN` first, falling back to legacy `BUGSINK_DSN`.
#[must_use]
pub fn resolve_dsn_from_env() -> Option<String> {
    resolve_dsn_with(|key| std::env::var(key).ok())
}

/// Pure helper for resolving canonical `ERRORS_DSN` with legacy `BUGSINK_DSN` fallback.
#[must_use]
pub fn resolve_dsn_with<F>(lookup: F) -> Option<String>
where
    F: Fn(&str) -> Option<String>,
{
    for key in ["ERRORS_DSN", "BUGSINK_DSN"] {
        if let Some(value) = lookup(key) {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_owned());
            }
        }
    }
    None
}

/// Wrap a serialized Sentry event JSON payload into a minimal Sentry envelope.
#[must_use]
pub fn format_envelope(event_json: &str) -> String {
    format!("{{}}\n{{\"type\":\"event\"}}\n{event_json}")
}

#[cfg(feature = "sentry-sdk")]
pub mod scrub;

#[cfg(feature = "sentry-sdk")]
pub mod sdk {
    //! Shared Sentry SDK initialization for Rust services. Events keep every
    //! detail except credentials, request bodies and headers, locals, and user
    //! fields other than the ID.

    use crate::resolve_dsn_from_env;
    use crate::scrub::{REDACTED, is_secret_key, scrub_text, scrub_value};
    use sentry::protocol::{Context, Event, Map, Request, Stacktrace, User, Value};

    /// Remove registers and frame locals, which can hold any value.
    pub fn scrub_stacktrace(stack: &mut Stacktrace) {
        stack.registers.clear();
        for frame in &mut stack.frames {
            frame.vars.clear();
        }
    }

    fn scrub_optional(text: &mut Option<String>) {
        if let Some(value) = text {
            *value = scrub_text(value);
        }
    }

    fn scrub_map(values: &mut Map<String, Value>) {
        for (key, value) in values {
            *value = if is_secret_key(key) {
                Value::from(REDACTED)
            } else {
                scrub_value(value)
            };
        }
    }

    /// Of a request only the method and the scrubbed URL are kept.
    fn scrub_request(request: Request) -> Request {
        Request {
            url: request
                .url
                .and_then(|url| scrub_text(url.as_str()).parse().ok()),
            method: request.method,
            ..Request::default()
        }
    }

    fn scrub_contexts(contexts: &mut Map<String, Context>) {
        // A response context holds headers and cookies.
        contexts.retain(|_, context| !matches!(context, Context::Response(_)));
        for context in contexts.values_mut() {
            if let Context::Other(values) = context {
                scrub_map(values);
            }
        }
    }

    fn scrub_stacks(event: &mut Event<'static>) {
        for exception in &mut event.exception.values {
            scrub_optional(&mut exception.value);
            for stack in [&mut exception.stacktrace, &mut exception.raw_stacktrace]
                .into_iter()
                .flatten()
            {
                scrub_stacktrace(stack);
            }
        }
        for thread in &mut event.threads.values {
            for stack in [&mut thread.stacktrace, &mut thread.raw_stacktrace]
                .into_iter()
                .flatten()
            {
                scrub_stacktrace(stack);
            }
        }
        if let Some(stack) = &mut event.stacktrace {
            scrub_stacktrace(stack);
        }
    }

    /// Remove credentials from an event, keep everything that explains the
    /// failure, and name the service in a tag.
    pub fn scrub_server_event(
        service_label: &str,
        mut event: Event<'static>,
    ) -> Option<Event<'static>> {
        let log_entry = event.logentry.take().map(|entry| entry.message);
        event.message = event.message.or(log_entry);
        scrub_optional(&mut event.message);
        scrub_optional(&mut event.transaction);
        scrub_optional(&mut event.culprit);
        event.request = event.request.map(scrub_request);
        event.user = event.user.and_then(|user| user.id).map(|id| User {
            id: Some(id),
            ..User::default()
        });
        scrub_map(&mut event.extra);
        scrub_contexts(&mut event.contexts);
        for (key, value) in &mut event.tags {
            *value = if is_secret_key(key) {
                REDACTED.to_owned()
            } else {
                scrub_text(value)
            };
        }
        event
            .tags
            .insert("service".to_owned(), service_label.to_owned());
        for breadcrumb in &mut event.breadcrumbs.values {
            scrub_optional(&mut breadcrumb.message);
            scrub_map(&mut breadcrumb.data);
        }
        scrub_stacks(&mut event);
        Some(event)
    }

    /// Initialize first-party Errors reporting from `ERRORS_DSN` (or `BUGSINK_DSN`).
    #[must_use]
    pub fn start_server_reporting(service_label: &'static str) -> Option<sentry::ClientInitGuard> {
        let dsn = resolve_dsn_from_env()?;
        Some(sentry::init((
            dsn,
            sentry::ClientOptions::new()
                .environment(
                    std::env::var("ENVIRONMENT").unwrap_or_else(|_| "production".to_owned()),
                )
                .maybe_release(std::env::var("VERSION").ok())
                .send_default_pii(false)
                .before_send(move |event| scrub_server_event(service_label, event)),
        )))
    }
}

#[cfg(test)]
mod tests {
    use super::{ParsedDsn, format_envelope, resolve_dsn_with};

    #[test]
    fn parses_public_and_in_cluster_dsns() {
        let public = ParsedDsn::parse("https://abc123@logging.sjer.red/17");
        assert!(public.is_ok());
        if let Ok(dsn) = public {
            assert_eq!(
                dsn.envelope_url(),
                "https://logging.sjer.red/api/17/envelope/"
            );
            assert_eq!(dsn.store_url(), "https://logging.sjer.red/api/17/store/");
            assert_eq!(
                dsn.sentry_auth_header("glitter-boys/0.1"),
                "Sentry sentry_version=7, sentry_key=abc123, sentry_client=glitter-boys/0.1"
            );
        }

        let internal =
            ParsedDsn::parse("http://key42@errors-ingest.errors.svc.cluster.local:7371/42");
        assert!(internal.is_ok());
        if let Ok(dsn) = internal {
            assert_eq!(
                dsn.envelope_url(),
                "http://errors-ingest.errors.svc.cluster.local:7371/api/42/envelope/"
            );
        }
        let ipv6_no_port = ParsedDsn::parse("http://key9@[::1]/9");
        assert!(ipv6_no_port.is_ok());
        if let Ok(dsn) = ipv6_no_port {
            assert_eq!(dsn.host, "[::1]");
            assert_eq!(dsn.port, None);
            assert_eq!(dsn.envelope_url(), "http://[::1]/api/9/envelope/");
        }

        let ipv6_with_port = ParsedDsn::parse("http://key9@[2001:db8::1]:7371/9");
        assert!(ipv6_with_port.is_ok());
        if let Ok(dsn) = ipv6_with_port {
            assert_eq!(dsn.host, "[2001:db8::1]");
            assert_eq!(dsn.port, Some(7371));
            assert_eq!(
                dsn.envelope_url(),
                "http://[2001:db8::1]:7371/api/9/envelope/"
            );
        }
    }

    #[test]
    fn rejects_invalid_dsns() {
        assert!(ParsedDsn::parse("ftp://abc@logging.sjer.red/1").is_err());
        assert!(ParsedDsn::parse("https://abc:secret@logging.sjer.red/1").is_err());
        assert!(ParsedDsn::parse("https://abc@logging.sjer.red/not-a-number").is_err());
        assert!(ParsedDsn::parse("https://abc@logging.sjer.red/1?foo=bar").is_err());
        assert!(ParsedDsn::parse("http://abc@::1/1").is_err());
        assert!(ParsedDsn::parse("http://abc@[::1/1").is_err());
        assert!(ParsedDsn::parse("http://abc@[]/1").is_err());
        assert!(ParsedDsn::parse("http://abc@[::1]extra/1").is_err());
    }

    #[test]
    fn resolves_canonical_errors_dsn_before_legacy_bugsink_dsn() {
        let resolved = resolve_dsn_with(|key| match key {
            "ERRORS_DSN" => Some("https://new@logging.sjer.red/1".to_owned()),
            "BUGSINK_DSN" => Some("https://old@logging.sjer.red/1".to_owned()),
            _ => None,
        });
        assert_eq!(resolved.as_deref(), Some("https://new@logging.sjer.red/1"));

        let fallback = resolve_dsn_with(|key| match key {
            "ERRORS_DSN" => Some("  ".to_owned()),
            "BUGSINK_DSN" => Some("https://old@logging.sjer.red/1".to_owned()),
            _ => None,
        });
        assert_eq!(fallback.as_deref(), Some("https://old@logging.sjer.red/1"));

        let new_only = resolve_dsn_with(|key| {
            (key == "ERRORS_DSN").then(|| "https://new@logging.sjer.red/1".to_owned())
        });
        assert_eq!(new_only.as_deref(), Some("https://new@logging.sjer.red/1"));

        assert_eq!(resolve_dsn_with(|_| None), None);
        assert_eq!(resolve_dsn_with(|_| Some(String::new())), None);
    }

    #[test]
    fn wraps_event_json_in_sentry_envelope() {
        assert_eq!(
            format_envelope("{\"message\":\"boom\"}"),
            "{}\n{\"type\":\"event\"}\n{\"message\":\"boom\"}"
        );
    }

    #[cfg(feature = "sentry-sdk")]
    #[test]
    fn keeps_event_details_and_removes_credentials() -> Result<(), serde_json::Error> {
        let event = serde_json::from_value(serde_json::json!({
            "logger": "charts::storage",
            "message": "upload of chart scout failed: password=hunter2",
            "user": {"id": "42", "email": "a@example.test", "ip_address": "192.0.2.1"},
            "request": {
                "url": "https://charts.example.test/api?token=abc&page=2",
                "method": "POST",
                "data": "body",
                "headers": {"x-any": "1"},
                "cookies": "a=1"
            },
            "tags": {"route": "/api/charts", "api_key": "abc"},
            "extra": {"nested": {"token": "abc", "chart": "scout"}},
            "contexts": {
                "Rust Tracing Fields": {"type": "unknown", "requestId": "r-1", "secret": "abc"},
                "response": {"type": "response", "cookies": "a=1"}
            },
            "breadcrumbs": {"values": [
                {"message": "sent Bearer abc", "data": {"token": "abc", "path": "/a"}}
            ]},
            "exception": {"values": [
                {"type": "SqliteError", "value": "database is locked"},
                {
                    "type": "UploadError",
                    "value": "connect postgres://app:hunter2@db/app",
                    "stacktrace": {"frames": [{
                        "function": "run",
                        "abs_path": "/src/main.rs",
                        "vars": {"body": "local"}
                    }]}
                }
            ]},
            "threads": {"values": [{
                "name": "worker",
                "stacktrace": {"frames": [{"function": "poll", "vars": {"body": "local"}}]}
            }]}
        }))?;
        let scrubbed = serde_json::to_value(super::sdk::scrub_server_event("Charts", event))?;
        assert_eq!(
            scrubbed["message"],
            "upload of chart scout failed: password=[REDACTED]"
        );
        assert_eq!(scrubbed["user"], serde_json::json!({"id": "42"}));
        assert_eq!(scrubbed["request"]["method"], "POST");
        assert_eq!(
            scrubbed["tags"],
            serde_json::json!({
                "route": "/api/charts", "api_key": "[REDACTED]", "service": "Charts"
            })
        );
        assert_eq!(
            scrubbed["extra"]["nested"],
            serde_json::json!({"token": "[REDACTED]", "chart": "scout"})
        );
        assert_eq!(
            scrubbed["contexts"]["Rust Tracing Fields"]["requestId"],
            "r-1"
        );
        assert_eq!(
            scrubbed["exception"]["values"][0]["value"],
            "database is locked"
        );
        assert_eq!(
            scrubbed["exception"]["values"][1]["value"],
            "connect postgres://[REDACTED]@db/app"
        );
        assert_eq!(
            scrubbed["exception"]["values"][1]["stacktrace"]["frames"][0]["abs_path"],
            "/src/main.rs"
        );
        assert_eq!(scrubbed["threads"]["values"][0]["name"], "worker");
        let text = scrubbed.to_string();
        for gone in [
            "abc",
            "hunter2",
            "body",
            "x-any",
            "cookies",
            "local",
            "example.test\"",
            "192.0.2.1",
        ] {
            assert!(!text.contains(gone), "event still holds {gone}: {text}");
        }
        Ok(())
    }
}
