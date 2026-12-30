use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::error::AppError;

pub const DEFAULT_REFERENCE_CHECK_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ActiveReference {
    pub source: String,
    pub target: String,
}

#[derive(Clone)]
pub struct ReferenceCheckEndpoint {
    pub source: String,
    pub url: String,
    token: Option<String>,
}

impl std::fmt::Debug for ReferenceCheckEndpoint {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ReferenceCheckEndpoint")
            .field("source", &self.source)
            .field("url", &self.url)
            .field("has_token", &self.token.is_some())
            .finish()
    }
}

impl ReferenceCheckEndpoint {
    pub fn new(source: impl Into<String>, url: impl Into<String>, token: Option<String>) -> Self {
        Self {
            source: source.into(),
            url: url.into(),
            token,
        }
    }
}

/// Checks Delivery and Argo for active references to a chart version before
/// allowing a yank. Fails closed if unconfigured or if any upstream check
/// errors or times out.
#[derive(Clone, Debug)]
pub struct ReferenceChecker {
    endpoints: Vec<ReferenceCheckEndpoint>,
    timeout: Duration,
}

impl ReferenceChecker {
    pub fn unconfigured() -> Self {
        Self {
            endpoints: Vec::new(),
            timeout: DEFAULT_REFERENCE_CHECK_TIMEOUT,
        }
    }

    pub fn from_endpoints(endpoints: Vec<ReferenceCheckEndpoint>) -> Self {
        Self {
            endpoints,
            timeout: DEFAULT_REFERENCE_CHECK_TIMEOUT,
        }
    }

    #[must_use]
    pub fn with_timeout(self, timeout: Duration) -> Self {
        Self { timeout, ..self }
    }

    pub fn is_configured(&self) -> bool {
        !self.endpoints.is_empty()
    }

    pub async fn check_references(
        &self,
        chart: &str,
        version: &str,
    ) -> Result<Vec<ActiveReference>, AppError> {
        if self.endpoints.is_empty() {
            return Err(AppError::Unavailable(
                "cannot verify Delivery/Argo references: no reference check endpoint is configured"
                    .to_owned(),
            ));
        }

        let client = reqwest::Client::builder()
            .timeout(self.timeout)
            .build()
            .map_err(|err| {
                AppError::Unavailable(format!(
                    "failed to build reference-check HTTP client: {err}"
                ))
            })?;

        let mut active = Vec::new();
        for endpoint in &self.endpoints {
            let found = query_endpoint(&client, endpoint, chart, version).await?;
            active.extend(found);
        }
        Ok(active)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReferenceCheckResponse {
    #[serde(default)]
    referenced: bool,
    #[serde(default)]
    references: Vec<ReferenceEntry>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum ReferenceEntry {
    Detailed { source: String, target: String },
    Target(String),
}

async fn query_endpoint(
    client: &reqwest::Client,
    endpoint: &ReferenceCheckEndpoint,
    chart: &str,
    version: &str,
) -> Result<Vec<ActiveReference>, AppError> {
    let url =
        reqwest::Url::parse_with_params(&endpoint.url, &[("chart", chart), ("version", version)])
            .map_err(|err| {
            AppError::Unavailable(format!(
                "invalid {} reference check URL '{}': {err}",
                endpoint.source, endpoint.url
            ))
        })?;

    let mut request = client.get(url);
    if let Some(token) = &endpoint.token {
        request = request.bearer_auth(token);
    }

    let response = request.send().await.map_err(|err| {
        AppError::Unavailable(format!("{} reference check failed: {err}", endpoint.source))
    })?;

    if !response.status().is_success() {
        return Err(AppError::Unavailable(format!(
            "{} reference check returned HTTP {}",
            endpoint.source,
            response.status().as_u16()
        )));
    }

    let body: ReferenceCheckResponse = response.json().await.map_err(|err| {
        AppError::Unavailable(format!(
            "{} reference check returned invalid JSON: {err}",
            endpoint.source
        ))
    })?;

    let mut references = Vec::with_capacity(body.references.len());
    for entry in body.references {
        match entry {
            ReferenceEntry::Detailed { source, target } => {
                references.push(ActiveReference { source, target });
            }
            ReferenceEntry::Target(target) => {
                references.push(ActiveReference {
                    source: endpoint.source.clone(),
                    target,
                });
            }
        }
    }

    if body.referenced && references.is_empty() {
        references.push(ActiveReference {
            source: endpoint.source.clone(),
            target: format!("{chart}@{version}"),
        });
    }

    Ok(references)
}

const fn default_dry_run() -> bool {
    true
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YankRequest {
    #[serde(default = "default_dry_run")]
    pub dry_run: bool,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub force: bool,
}

impl Default for YankRequest {
    fn default() -> Self {
        Self {
            dry_run: true,
            reason: None,
            force: false,
        }
    }
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct YankResponse {
    pub chart: String,
    pub version: String,
    pub dry_run: bool,
    pub yanked: bool,
    pub already_yanked: bool,
    pub would_yank: bool,
    pub blocked: bool,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub yanked_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub reason: Option<String>,
    pub archive_preserved: bool,
    pub archive_filename: String,
    pub active_references: Vec<ActiveReference>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnyankRequest {
    #[serde(default = "default_dry_run")]
    pub dry_run: bool,
}

impl Default for UnyankRequest {
    fn default() -> Self {
        Self { dry_run: true }
    }
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UnyankResponse {
    pub chart: String,
    pub version: String,
    pub dry_run: bool,
    pub yanked: bool,
    pub already_active: bool,
    pub archive_filename: String,
}
