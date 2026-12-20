use crate::anthropic_batch::admission::BatchAdmission;
use crate::anthropic_batch::ledger::{BatchLedger, BatchReservation, OwnedBatch};
use crate::catalog::ModelCatalog;
use crate::config::GatewayConfig;
use crate::policy::PolicyEngine;
use crate::types::{CallerContext, GatewayError, VirtualKeyRecord};
use axum::body::{Body, Bytes};
use axum::http::{HeaderMap, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use chrono::{DateTime, Utc};
use futures_util::stream;
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use std::sync::Arc;
use std::time::Duration;

mod recovery;
mod results;
mod upstream;
pub(crate) use recovery::BatchRecoveryRequest;
use results::SettlingResults;
use upstream::{read_metadata, response_headers};

const BATCH_PATH: &str = "v1/messages/batches";
const MAX_METADATA_BYTES: usize = 128 * 1024;
const MAX_RESULT_LINE_BYTES: usize = 16 * 1024 * 1024;
const BATCH_RECONCILE_TIMEOUT: Duration = Duration::from_secs(75);
const MAX_BATCHES_PER_RECONCILIATION: usize = 5;

pub(crate) enum BatchRoute {
    Create,
    Retrieve(String),
    Results(String),
    Cancel(String),
    Delete(String),
    Unsupported,
}

impl BatchRoute {
    pub(crate) fn from_path(method: &Method, path: &str) -> Result<Option<Self>, GatewayError> {
        // The generic proxy uses a URL parser after routing. Reject ambiguous
        // Anthropic paths before that parser or the upstream can normalize them.
        if path.contains(['%', '\\', '?', '#'])
            || path.contains("//")
            || path.split('/').any(|segment| matches!(segment, "." | ".."))
        {
            return Err(GatewayError::BadRequest(
                "invalid Anthropic request path".to_owned(),
            ));
        }
        let path = path.trim_matches('/');
        if path == BATCH_PATH {
            return Ok(Some(if method == Method::POST {
                Self::Create
            } else {
                Self::Unsupported
            }));
        }
        let Some(path) = path.strip_prefix("v1/messages/batches/") else {
            return Ok(None);
        };
        let (id, operation) = path.split_once('/').unwrap_or((path, ""));
        if !valid_provider_id(id) {
            return Ok(Some(Self::Unsupported));
        }
        Ok(Some(match (method, operation) {
            (&Method::GET, "") => Self::Retrieve(id.to_owned()),
            (&Method::GET, "results") => Self::Results(id.to_owned()),
            (&Method::POST, "cancel") => Self::Cancel(id.to_owned()),
            (&Method::DELETE, "") => Self::Delete(id.to_owned()),
            _ => Self::Unsupported,
        }))
    }
}

fn valid_provider_id(id: &str) -> bool {
    id.starts_with("msgbatch_")
        && id.len() <= 128
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

#[derive(Clone)]
pub(crate) struct BatchProxy {
    ledger: BatchLedger,
    catalog: Arc<ModelCatalog>,
    config: Arc<GatewayConfig>,
    http: reqwest::Client,
}

#[derive(Deserialize)]
struct ProviderBatch {
    id: String,
    created_at: Option<DateTime<Utc>>,
    ended_at: Option<DateTime<Utc>>,
}

struct MetadataResponse {
    status: StatusCode,
    headers: HeaderMap,
    body: Bytes,
}

impl MetadataResponse {
    fn into_response(self) -> Response {
        (self.status, self.headers, self.body).into_response()
    }

    fn batch(&self) -> Result<ProviderBatch, GatewayError> {
        serde_json::from_slice::<ProviderBatch>(&self.body)
            .ok()
            .filter(|metadata| valid_provider_id(&metadata.id))
            .ok_or_else(|| GatewayError::Upstream("invalid Anthropic batch metadata".to_owned()))
    }
}

struct ProviderVersion<'a> {
    version: &'a str,
    beta: Option<&'a str>,
}

#[derive(Debug, Default, Serialize)]
pub(crate) struct BatchReconciliation {
    pub(crate) completed: usize,
    pub(crate) in_progress: usize,
    pub(crate) failed: Vec<uuid::Uuid>,
    pub(crate) unresolved_submissions: i64,
}

impl BatchProxy {
    pub(crate) fn new(
        pool: PgPool,
        config: Arc<GatewayConfig>,
        catalog: Arc<ModelCatalog>,
    ) -> Result<Self, GatewayError> {
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(Duration::from_secs(60))
            .build()
            .map_err(|error| {
                GatewayError::Config(format!("build Anthropic batch client: {error}"))
            })?;
        Ok(Self {
            ledger: BatchLedger::new(pool),
            catalog,
            config,
            http,
        })
    }

    pub(crate) async fn handle(
        &self,
        route: BatchRoute,
        caller: &CallerContext,
        key: &VirtualKeyRecord,
        policy: &PolicyEngine,
        headers: &HeaderMap,
        body: Bytes,
    ) -> Result<Response, GatewayError> {
        if !key.enabled || key.revoked_at.is_some() {
            return Err(GatewayError::Forbidden(
                "virtual key is disabled or revoked".to_owned(),
            ));
        }
        if headers.contains_key("anthropic-workspace-id") {
            return Err(GatewayError::BadRequest(
                "Anthropic batches use the gateway's configured workspace".to_owned(),
            ));
        }
        match route {
            BatchRoute::Create => self.create(caller, key, policy, headers, body).await,
            BatchRoute::Retrieve(id) => {
                let batch = self.ledger.find_owned(key.id, &id).await?;
                self.get_metadata(&batch)
                    .await
                    .map(MetadataResponse::into_response)
            }
            BatchRoute::Cancel(id) => {
                let batch = self.ledger.find_owned(key.id, &id).await?;
                self.metadata(
                    Method::POST,
                    &format!("{BATCH_PATH}/{}/cancel", batch.provider_id),
                    batch.version(),
                    Bytes::new(),
                )
                .await
                .map(MetadataResponse::into_response)
            }
            BatchRoute::Delete(id) => {
                let batch = self.ledger.find_owned(key.id, &id).await?;
                if batch.settled_at.is_none() {
                    return Err(GatewayError::BadRequest(
                        "Anthropic batch results must settle before deletion".to_owned(),
                    ));
                }
                self.metadata(
                    Method::DELETE,
                    &format!("{BATCH_PATH}/{}", batch.provider_id),
                    batch.version(),
                    Bytes::new(),
                )
                .await
                .map(MetadataResponse::into_response)
            }
            BatchRoute::Results(id) => {
                let batch = self.ledger.find_owned(key.id, &id).await?;
                self.results(batch).await
            }
            BatchRoute::Unsupported => Err(GatewayError::Forbidden(
                "Anthropic batch operation is unavailable through virtual keys".to_owned(),
            )),
        }
    }

    async fn create(
        &self,
        caller: &CallerContext,
        key: &VirtualKeyRecord,
        policy: &PolicyEngine,
        headers: &HeaderMap,
        body: Bytes,
    ) -> Result<Response, GatewayError> {
        let version = read_header(headers, "anthropic-version")?.ok_or_else(|| {
            GatewayError::BadRequest("missing Anthropic batch API version".to_owned())
        })?;
        let beta = read_header(headers, "anthropic-beta")?;
        if headers.contains_key(header::CONTENT_ENCODING) {
            return Err(GatewayError::BadRequest(
                "Anthropic batch create requires uncompressed JSON".to_owned(),
            ));
        }
        let admission = BatchAdmission::from_body(&body, &self.catalog, Utc::now())?;
        policy
            .authorize_anthropic_batch(key, &admission.models, admission.estimated_tokens)
            .await?;
        // Check bootstrap configuration before reserving a batch we cannot send.
        self.upstream_key()?;
        let reservation = self
            .ledger
            .reserve(BatchReservation {
                caller,
                version,
                beta,
                items: &admission.items,
            })
            .await?;

        let owned = self.clone();
        let version = version.to_owned();
        let beta = beta.map(str::to_owned);
        // Keep the short create/commit sequence alive if the submitting client
        // disconnects after passing admission. A lost provider response leaves
        // the durable reservation charged and operator-visible for recovery.
        tokio::spawn(async move {
            let result = owned
                .submit(
                    reservation,
                    ProviderVersion {
                        version: &version,
                        beta: beta.as_deref(),
                    },
                    body,
                )
                .await;
            if let Err(error) = &result {
                tracing::error!(%reservation, %error, "Anthropic batch submission did not settle");
            }
            result.map(MetadataResponse::into_response)
        })
        .await
        .map_err(|error| GatewayError::Internal(format!("Anthropic batch task failed: {error}")))?
    }

    async fn submit(
        &self,
        reservation: uuid::Uuid,
        version: ProviderVersion<'_>,
        body: Bytes,
    ) -> Result<MetadataResponse, GatewayError> {
        let response = self
            .metadata(Method::POST, BATCH_PATH, version, body)
            .await?;
        if response.status.is_success() {
            let metadata = response.batch()?;
            self.ledger.accept(reservation, &metadata.id).await?;
        } else if response.status.is_client_error()
            && response.status != StatusCode::REQUEST_TIMEOUT
        {
            self.ledger.reject(reservation).await?;
        } else {
            tracing::error!(%reservation, status = %response.status, "Anthropic batch create requires reconciliation");
        }
        Ok(response)
    }

    async fn results(&self, batch: OwnedBatch) -> Result<Response, GatewayError> {
        let ended_at = if let Some(ended_at) = batch.ended_at {
            ended_at
        } else {
            let metadata = self.get_metadata(&batch).await?;
            if !metadata.status.is_success() {
                return Ok(metadata.into_response());
            }
            let Some(at) = metadata.batch()?.ended_at else {
                return Err(GatewayError::BadRequest(
                    "Anthropic batch has not ended".to_owned(),
                ));
            };
            at
        };
        let response = self.open_results(&batch).await?;
        if !response.status().is_success() {
            return read_metadata(response)
                .await
                .map(MetadataResponse::into_response);
        }
        let status = response.status();
        let headers = response_headers(&response);
        let body = self.settling_results(batch, ended_at, response).await?;
        Ok((
            status,
            headers,
            Body::from_stream(stream::try_unfold(body, SettlingResults::next_chunk)),
        )
            .into_response())
    }

    async fn settling_results(
        &self,
        batch: OwnedBatch,
        ended_at: DateTime<Utc>,
        response: reqwest::Response,
    ) -> Result<SettlingResults, GatewayError> {
        SettlingResults::new(
            response,
            self.ledger.clone(),
            self.catalog.clone(),
            batch,
            ended_at,
        )
        .await
    }

    async fn open_results(&self, batch: &OwnedBatch) -> Result<reqwest::Response, GatewayError> {
        self.send(
            Method::GET,
            &format!("{BATCH_PATH}/{}/results", batch.provider_id),
            batch.version(),
            Bytes::new(),
            None,
        )
        .await
    }

    pub(crate) async fn reconcile_due(&self) -> Result<BatchReconciliation, GatewayError> {
        let mut report = BatchReconciliation {
            unresolved_submissions: self.ledger.unresolved_submissions().await?,
            ..Default::default()
        };
        for _ in 0..MAX_BATCHES_PER_RECONCILIATION {
            let Some(batch) = self.ledger.claim_due().await? else {
                break;
            };
            let id = batch.id;
            match tokio::time::timeout(BATCH_RECONCILE_TIMEOUT, self.reconcile_batch(batch)).await {
                Ok(Ok(true)) => report.completed += 1,
                Ok(Ok(false)) => report.in_progress += 1,
                Ok(Err(error)) => {
                    tracing::error!(%id, %error, "Anthropic batch settlement deferred");
                    report.failed.push(id);
                }
                Err(_) => {
                    tracing::warn!(%id, "Anthropic batch exceeded its reconciliation attempt deadline");
                    report.failed.push(id);
                }
            }
        }
        Ok(report)
    }

    async fn reconcile_batch(&self, batch: OwnedBatch) -> Result<bool, GatewayError> {
        let metadata = self.get_metadata(&batch).await?;
        if !metadata.status.is_success() {
            return Err(GatewayError::Upstream(format!(
                "Anthropic batch metadata HTTP {}",
                metadata.status
            )));
        }
        let Some(ended_at) = metadata.batch()?.ended_at else {
            return Ok(false);
        };
        let response = self.open_results(&batch).await?;
        if !response.status().is_success() {
            return Err(GatewayError::Upstream(format!(
                "Anthropic batch results HTTP {}",
                response.status()
            )));
        }
        let mut results = self.settling_results(batch, ended_at, response).await?;
        while let Some((_, next)) = results.next_chunk().await? {
            results = next;
        }
        Ok(true)
    }

    async fn get_metadata(&self, batch: &OwnedBatch) -> Result<MetadataResponse, GatewayError> {
        let response = self
            .metadata(
                Method::GET,
                &format!("{BATCH_PATH}/{}", batch.provider_id),
                batch.version(),
                Bytes::new(),
            )
            .await?;
        if response.status.is_success() && response.batch()?.id != batch.provider_id {
            return Err(GatewayError::Upstream(
                "Anthropic returned metadata for another batch".to_owned(),
            ));
        }
        Ok(response)
    }
}

impl OwnedBatch {
    fn version(&self) -> ProviderVersion<'_> {
        ProviderVersion {
            version: &self.version,
            beta: self.beta.as_deref(),
        }
    }
}

fn read_header<'a>(
    headers: &'a HeaderMap,
    name: &'static str,
) -> Result<Option<&'a str>, GatewayError> {
    headers
        .get(name)
        .map(|value| value.to_str())
        .transpose()
        .map_err(|_| GatewayError::BadRequest(format!("invalid {name} header")))
}

#[cfg(test)]
mod tests;
