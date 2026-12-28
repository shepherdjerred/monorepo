use crate::types::GatewayError;
use std::env;
use std::path::PathBuf;

#[derive(Debug, Clone)]
pub struct UpstreamUrls {
    pub openai: String,
    pub anthropic: String,
    pub google: String,
    pub groq: String,
}

impl Default for UpstreamUrls {
    fn default() -> Self {
        Self {
            openai: "https://api.openai.com".to_owned(),
            anthropic: "https://api.anthropic.com".to_owned(),
            google: "https://generativelanguage.googleapis.com".to_owned(),
            groq: "https://api.groq.com".to_owned(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct UpstreamKeys {
    pub openai: Option<String>,
    pub anthropic: Option<String>,
    pub google: Option<String>,
    pub groq: Option<String>,
}

#[derive(Debug, Clone)]
pub struct GatewayConfig {
    pub host: String,
    pub port: u16,
    pub proxy_host: String,
    pub proxy_port: u16,
    pub database_url: Option<String>,
    pub catalog_path: PathBuf,
    pub admin_token: Option<String>,
    pub batch_reconcile_token: Option<String>,
    /// Lets the billing worker report what providers billed, and nothing else.
    pub billing_ingest_token: Option<String>,
    pub fleet_heartbeat_token: Option<String>,
    pub otlp_endpoint: Option<String>,
    pub seaweedfs_endpoint: Option<String>,
    pub seaweedfs_bucket: String,
    pub seaweedfs_access_key: Option<String>,
    pub seaweedfs_secret_key: Option<String>,
    pub seaweedfs_region: String,
    pub ca_cert_path: Option<PathBuf>,
    pub ca_key_path: Option<PathBuf>,
    pub upstream_urls: UpstreamUrls,
    pub upstream_keys: UpstreamKeys,
    pub service_name: String,
}

impl GatewayConfig {
    pub fn from_env() -> Result<Self, GatewayError> {
        let port = parse_port("PORT", 7480)?;
        let proxy_port = parse_port("PROXY_PORT", 8080)?;
        let admin_token = non_empty_env("ADMIN_TOKEN");
        let batch_reconcile_token = non_empty_env("LLM_GATEWAY_BATCH_RECONCILE_TOKEN");
        let billing_ingest_token = non_empty_env("LLM_GATEWAY_BILLING_INGEST_TOKEN");
        let fleet_heartbeat_token = non_empty_env("LLM_GATEWAY_FLEET_HEARTBEAT_TOKEN");
        if fleet_heartbeat_token.is_none() {
            tracing::warn!("LLM_GATEWAY_FLEET_HEARTBEAT_TOKEN not set; refusing fleet heartbeats");
        }
        check_distinct([
            &admin_token,
            &batch_reconcile_token,
            &billing_ingest_token,
            &fleet_heartbeat_token,
        ])?;

        let catalog_path = env::var("CATALOG_PATH")
            .map(PathBuf::from)
            .unwrap_or_else(|_| default_catalog_path());

        let defaults = UpstreamUrls::default();
        let upstream_urls = UpstreamUrls {
            openai: non_empty_env("UPSTREAM_OPENAI_URL").unwrap_or(defaults.openai),
            anthropic: non_empty_env("UPSTREAM_ANTHROPIC_URL").unwrap_or(defaults.anthropic),
            google: non_empty_env("UPSTREAM_GOOGLE_URL").unwrap_or(defaults.google),
            groq: non_empty_env("UPSTREAM_GROQ_URL").unwrap_or(defaults.groq),
        };

        Ok(Self {
            host: non_empty_env("HOST").unwrap_or_else(|| "0.0.0.0".to_owned()),
            port,
            proxy_host: non_empty_env("PROXY_HOST").unwrap_or_else(|| "0.0.0.0".to_owned()),
            proxy_port,
            database_url: non_empty_env("DATABASE_URL"),
            catalog_path,
            admin_token,
            batch_reconcile_token,
            billing_ingest_token,
            fleet_heartbeat_token,
            otlp_endpoint: non_empty_env("OTEL_EXPORTER_OTLP_ENDPOINT"),
            seaweedfs_endpoint: non_empty_env("SEAWEEDFS_ENDPOINT"),
            seaweedfs_bucket: non_empty_env("SEAWEEDFS_BUCKET")
                .unwrap_or_else(|| "llm-archive".to_owned()),
            seaweedfs_access_key: non_empty_env("SEAWEEDFS_ACCESS_KEY"),
            seaweedfs_secret_key: non_empty_env("SEAWEEDFS_SECRET_KEY"),
            seaweedfs_region: non_empty_env("SEAWEEDFS_REGION")
                .unwrap_or_else(|| "us-east-1".to_owned()),
            ca_cert_path: non_empty_env("CA_CERT_PATH").map(PathBuf::from),
            ca_key_path: non_empty_env("CA_KEY_PATH").map(PathBuf::from),
            upstream_urls,
            upstream_keys: UpstreamKeys {
                openai: non_empty_env("OPENAI_API_KEY"),
                anthropic: non_empty_env("ANTHROPIC_API_KEY"),
                google: non_empty_env("GEMINI_API_KEY")
                    .or_else(|| non_empty_env("GOOGLE_GENERATIVE_AI_API_KEY")),
                groq: non_empty_env("GROQ_API_KEY"),
            },
            service_name: non_empty_env("OTEL_SERVICE_NAME")
                .unwrap_or_else(|| "llm-gateway".to_owned()),
        })
    }

    #[must_use]
    pub fn configured_secret_values(&self) -> Vec<String> {
        [
            self.admin_token.as_ref(),
            self.batch_reconcile_token.as_ref(),
            self.billing_ingest_token.as_ref(),
            self.fleet_heartbeat_token.as_ref(),
            self.seaweedfs_access_key.as_ref(),
            self.seaweedfs_secret_key.as_ref(),
            self.upstream_keys.openai.as_ref(),
            self.upstream_keys.anthropic.as_ref(),
            self.upstream_keys.google.as_ref(),
            self.upstream_keys.groq.as_ref(),
        ]
        .into_iter()
        .flatten()
        .filter(|s| s.len() >= 8)
        .cloned()
        .collect()
    }

    #[cfg(test)]
    #[must_use]
    pub(crate) fn test_default(admin_token: &str, service_name: &str) -> Self {
        Self {
            host: "127.0.0.1".to_owned(),
            port: 0,
            proxy_host: "127.0.0.1".to_owned(),
            proxy_port: 0,
            database_url: None,
            catalog_path: PathBuf::from("catalog.json"),
            admin_token: Some(admin_token.to_owned()),
            batch_reconcile_token: None,
            billing_ingest_token: None,
            fleet_heartbeat_token: None,
            otlp_endpoint: None,
            seaweedfs_endpoint: None,
            seaweedfs_bucket: "llm-archive".to_owned(),
            seaweedfs_access_key: None,
            seaweedfs_secret_key: None,
            seaweedfs_region: "us-east-1".to_owned(),
            ca_cert_path: None,
            ca_key_path: None,
            upstream_urls: UpstreamUrls::default(),
            upstream_keys: UpstreamKeys {
                openai: None,
                anthropic: None,
                google: None,
                groq: None,
            },
            service_name: service_name.to_owned(),
        }
    }
}

/// A shared value would give the holder of a narrow token the powers of the other one.
fn check_distinct(tokens: [&Option<String>; 4]) -> Result<(), GatewayError> {
    let mut tokens: Vec<&str> = tokens
        .into_iter()
        .flatten()
        .map(|token| token.trim())
        .collect();
    let configured = tokens.len();
    tokens.sort_unstable();
    tokens.dedup();
    if tokens.len() < configured {
        return Err(GatewayError::Config(
            "the admin, batch reconciliation, billing ingest and fleet heartbeat tokens must all \
             differ"
                .to_owned(),
        ));
    }
    Ok(())
}

fn non_empty_env(name: &str) -> Option<String> {
    env::var(name).ok().filter(|v| !v.trim().is_empty())
}

fn parse_port(name: &str, default: u16) -> Result<u16, GatewayError> {
    match non_empty_env(name) {
        None => Ok(default),
        Some(raw) => raw
            .parse::<u16>()
            .map_err(|err| GatewayError::Config(format!("invalid {name} '{raw}': {err}"))),
    }
}

fn default_catalog_path() -> PathBuf {
    let repo_rel = PathBuf::from("../llm-models/src/catalog.json");
    if repo_rel.exists() {
        return repo_rel;
    }
    let root_rel = PathBuf::from("packages/llm-models/src/catalog.json");
    if root_rel.exists() {
        return root_rel;
    }
    PathBuf::from("/etc/llm-gateway/catalog.json")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn service_tokens_must_differ() {
        let token = |value: &str| Some(value.to_owned());
        assert!(check_distinct([&token("a"), &token("b"), &token("c"), &token("d")]).is_ok());
        assert!(check_distinct([&token("a"), &None, &None, &None]).is_ok());
        assert!(check_distinct([&token("a"), &token("b"), &token(" a "), &None]).is_err());
        assert!(check_distinct([&None, &None, &token("c"), &token("c")]).is_err());
    }
}
