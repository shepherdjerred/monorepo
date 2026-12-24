//! Where a request goes at a provider, and with which credentials.

use super::google_path::rewrite_google_path_model;
use crate::config::GatewayConfig;
use crate::types::{GatewayError, Provider};
use axum::http::{HeaderMap, HeaderName, HeaderValue};

const CLAUDE_MESSAGES_PATH: &str = "v1/messages";
const GOOGLE_OPENAI_PREFIX: &str = "v1beta/openai/";

/// The path at `target` for a request that arrived as `/{route}/{rest}`. Another provider can take
/// it only if it offers the same OpenAI-compatible endpoint, or is Claude and can chat.
pub(super) fn upstream_path(
    route: Provider,
    rest: &str,
    target: Provider,
    model: Option<&str>,
) -> Result<String, GatewayError> {
    if route == target {
        return Ok(match model {
            Some(model) if target == Provider::Google => rewrite_google_path_model(rest, model),
            _ => rest.to_owned(),
        });
    }
    let endpoint = match route {
        Provider::Openai => rest.strip_prefix("v1/"),
        Provider::Groq => rest.strip_prefix("openai/v1/"),
        Provider::Google => rest.strip_prefix(GOOGLE_OPENAI_PREFIX),
        Provider::Anthropic | Provider::Xai | Provider::Meta => None,
    };
    let path = match (endpoint, target) {
        (
            Some(
                name @ ("chat/completions"
                | "responses"
                | "embeddings"
                | "audio/transcriptions"
                | "audio/translations"
                | "audio/speech"),
            ),
            Provider::Openai,
        ) => Some(format!("v1/{name}")),
        (
            Some(
                name @ ("chat/completions"
                | "responses"
                | "audio/transcriptions"
                | "audio/translations"
                | "audio/speech"),
            ),
            Provider::Groq,
        ) => Some(format!("openai/v1/{name}")),
        // The gateway translates the body too: see `claude_chat`.
        (Some("chat/completions"), Provider::Anthropic) => Some(CLAUDE_MESSAGES_PATH.to_owned()),
        (Some(name @ ("chat/completions" | "embeddings")), Provider::Google) => {
            Some(format!("{GOOGLE_OPENAI_PREFIX}{name}"))
        }
        _ => None,
    };
    path.ok_or_else(|| {
        GatewayError::BadRequest(format!(
            "provider '{}' cannot serve a request written for /{}/{rest}",
            target.as_str(),
            route.as_str(),
        ))
    })
}

pub(super) fn resolve_upstream_key(
    config: &GatewayConfig,
    provider: Provider,
) -> Result<&str, GatewayError> {
    let key = match provider {
        Provider::Openai => config.upstream_keys.openai.as_deref(),
        Provider::Anthropic => config.upstream_keys.anthropic.as_deref(),
        Provider::Google => config.upstream_keys.google.as_deref(),
        Provider::Groq => config.upstream_keys.groq.as_deref(),
        other => {
            return Err(GatewayError::Upstream(format!(
                "provider '{}' has no configured reverse-proxy upstream",
                other.as_str()
            )));
        }
    };
    key.filter(|k| !k.trim().is_empty()).ok_or_else(|| {
        GatewayError::Upstream(format!(
            "missing upstream API key for provider '{}'",
            provider.as_str()
        ))
    })
}

/// `route` is the provider the client addressed. Its query parameters mean nothing to another
/// provider, and no endpoint that crosses providers needs any.
pub(super) fn build_upstream_url(
    config: &GatewayConfig,
    route: Provider,
    provider: Provider,
    rest: &str,
    query: Option<&str>,
) -> Result<String, GatewayError> {
    let base = match provider {
        Provider::Openai => &config.upstream_urls.openai,
        Provider::Anthropic => &config.upstream_urls.anthropic,
        Provider::Google => &config.upstream_urls.google,
        Provider::Groq => &config.upstream_urls.groq,
        other => {
            return Err(GatewayError::Upstream(format!(
                "provider '{}' has no configured reverse-proxy base URL",
                other.as_str()
            )));
        }
    };

    let base_trimmed = base.trim_end_matches('/');
    let rest_trimmed = rest.trim_start_matches('/');
    let mut url = format!("{base_trimmed}/{rest_trimmed}");

    let kept: Vec<&str> = query
        .filter(|_| route == provider)
        .into_iter()
        .flat_map(|query| query.split('&'))
        .filter(|pair| !pair.is_empty() && !(route == Provider::Google && is_google_key(pair)))
        .collect();
    if !kept.is_empty() {
        url.push('?');
        url.push_str(&kept.join("&"));
    }

    Ok(url)
}

/// Google also takes an API key from the query, where a client's virtual key must not travel on.
/// <https://docs.cloud.google.com/apis/docs/system-parameters>
fn is_google_key(pair: &str) -> bool {
    reqwest::Url::parse(&format!("http://gateway/?{pair}")).map_or(true, |url| {
        url.query_pairs()
            .any(|(name, _)| matches!(name.as_ref(), "key" | "$key"))
    })
}

pub(super) fn build_upstream_headers(
    incoming: &HeaderMap,
    route: Provider,
    provider: Provider,
    path: &str,
    upstream_key: &str,
) -> HeaderMap {
    let mut out = HeaderMap::new();
    let mut client_accepts_gzip = false;
    for (name, value) in incoming {
        let lower = name.as_str().to_ascii_lowercase();
        if lower == "accept-encoding" {
            if value
                .to_str()
                .ok()
                .is_some_and(|v| v.to_ascii_lowercase().contains("gzip"))
            {
                client_accepts_gzip = true;
            }
            continue;
        }
        if is_hop_by_hop_header(&lower)
            || is_client_auth_or_attribution_header(&lower)
            || lower == "content-length"
            || (route != provider && is_provider_header(&lower))
        {
            continue;
        }
        out.append(name.clone(), value.clone());
    }
    if client_accepts_gzip {
        out.insert(
            HeaderName::from_static("accept-encoding"),
            HeaderValue::from_static("gzip"),
        );
    }

    let (mut bearer, mut own_header) = (false, None);
    match provider {
        Provider::Openai | Provider::Groq => bearer = true,
        Provider::Google if path.starts_with(GOOGLE_OPENAI_PREFIX) => bearer = true,
        Provider::Anthropic => own_header = Some("x-api-key"),
        Provider::Google => own_header = Some("x-goog-api-key"),
        Provider::Xai | Provider::Meta => {}
    }
    if bearer && let Ok(value) = HeaderValue::from_str(&format!("Bearer {upstream_key}")) {
        out.insert(HeaderName::from_static("authorization"), value);
    }
    if let Some(name) = own_header
        && let Ok(value) = HeaderValue::from_str(upstream_key)
    {
        out.insert(HeaderName::from_static(name), value);
    }

    out
}

pub(super) fn is_hop_by_hop_header(lower_name: &str) -> bool {
    matches!(
        lower_name,
        "host"
            | "connection"
            | "keep-alive"
            | "proxy-authenticate"
            | "proxy-authorization"
            | "te"
            | "trailers"
            | "transfer-encoding"
            | "upgrade"
    )
}

fn is_client_auth_or_attribution_header(lower_name: &str) -> bool {
    matches!(
        lower_name,
        "authorization"
            | "x-api-key"
            | "x-goog-api-key"
            | "x-llm-subject-kind"
            | "x-llm-subject-id"
            | "x-llm-caller"
            | "x-llm-workload"
            | "x-llm-host"
            | "x-llm-session-id"
            | "x-llm-launch-id"
            | "x-hc-terminal"
            | "x-agent-key"
    )
}

/// Headers that mean something only to the provider the client wrote the request for.
fn is_provider_header(lower_name: &str) -> bool {
    ["anthropic-", "openai-", "x-goog-"]
        .iter()
        .any(|prefix| lower_name.starts_with(prefix))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_openai_headers(incoming: &HeaderMap) -> HeaderMap {
        let openai = Provider::Openai;
        build_upstream_headers(incoming, openai, openai, "v1/responses", "sk-test")
    }

    #[test]
    fn a_google_key_and_another_providers_parameters_stay_behind() -> Result<(), GatewayError> {
        let up = || "http://up".to_owned();
        let mut config = crate::reverse_proxy::tests::test_config(up());
        config.upstream_urls.google = up();
        let (google, openai) = (Provider::Google, Provider::Openai);
        for (route, target, query, expected) in [
            (google, google, "key=gw_a&alt=sse", "http://up/p?alt=sse"),
            (google, google, "alt=sse&k%65y=gw_a", "http://up/p?alt=sse"),
            (google, google, "%24key=gw_a&&$key=gw_a", "http://up/p"),
            (
                google,
                google,
                "keys=1&pageToken=a%26b",
                "http://up/p?keys=1&pageToken=a%26b",
            ),
            (google, openai, "key=gw_a&alt=sse&$alt=sse", "http://up/p"),
            (openai, google, "key=gw_a&include[]=x", "http://up/p"),
            (
                openai,
                openai,
                "after=a&limit=2",
                "http://up/p?after=a&limit=2",
            ),
        ] {
            let url = build_upstream_url(&config, route, target, "p", Some(query))?;
            assert_eq!(url, expected, "{route:?} to {target:?} with {query}");
        }
        Ok(())
    }

    #[test]
    fn normalizes_accept_encoding_and_strips_x_llm_caller() {
        let mut incoming = HeaderMap::new();
        for (name, val) in [
            ("accept-encoding", "gzip, deflate, br, zstd"),
            ("x-llm-caller", "storm-brain"),
            ("x-llm-launch-id", "launch-1"),
            ("x-hc-terminal", "t16w"),
            ("x-agent-key", "antigravity:a1"),
        ] {
            incoming.insert(HeaderName::from_static(name), HeaderValue::from_static(val));
        }
        let out = build_openai_headers(&incoming);
        assert_eq!(
            out.get("accept-encoding").and_then(|v| v.to_str().ok()),
            Some("gzip")
        );
        for stripped in [
            "x-llm-caller",
            "x-llm-launch-id",
            "x-hc-terminal",
            "x-agent-key",
        ] {
            assert!(out.get(stripped).is_none());
        }

        let mut br_only = HeaderMap::new();
        br_only.insert(
            HeaderName::from_static("accept-encoding"),
            HeaderValue::from_static("br, zstd"),
        );
        assert!(
            build_openai_headers(&br_only)
                .get("accept-encoding")
                .is_none()
        );
    }
}
