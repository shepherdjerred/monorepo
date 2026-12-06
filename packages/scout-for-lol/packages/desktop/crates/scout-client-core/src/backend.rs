//! Bounded Scout backend client for pairing and durable observation delivery.

use std::future::Future;
use std::path::Path;
use std::time::Duration;

use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use thiserror::Error;
use url::Url;
use uuid::Uuid;

use crate::credentials::DeviceCredential;
use crate::desktop_api::{
    DESKTOP_CONTRACT_HEADER, DESKTOP_CONTRACT_VERSION, DEVICE_SCOPE_REQUESTS_PATH, DesktopApiError,
    DesktopApiErrorCode, DeviceScope, EXPLORE_STATUS_PATH, EmptyRequest, PAIRINGS_V2_PATH,
    PairingV2Response, ScopeRequest, ScopeRequestResponse,
};
use crate::diagnostics::sanitize_detail;
use crate::protocol::{
    CLIENT_UPGRADE_REQUIRED_STATUS, CheckInRequest, CheckInResponse, ClientUpgradeRequired,
    CreatePairingRequest, CreatePairingResponse, ExchangePairingRequest, ExchangePairingResponse,
    ObservationBatch, ObservationBatchReceipt, PROTOCOL_VERSION, RevokeDeviceResponse,
};

const REPLAY_UPLOAD_TIMEOUT: Duration = Duration::from_hours(1);

/// HTTP client restricted to a single validated Scout origin.
#[derive(Debug, Clone)]
pub struct ScoutBackendClient {
    http: Client,
    origin: Url,
}

/// Validate and normalize a Scout backend origin: HTTPS, or loopback HTTP in
/// local development, with no query or fragment and the path cleared.
///
/// The normalized form is also what scopes the device credential, so every
/// client of the same backend reads the same credential slot.
///
/// # Errors
///
/// Returns [`BackendError::Origin`] for anything that is not such an origin.
pub fn backend_origin(origin: &str) -> Result<Url, BackendError> {
    let mut parsed = Url::parse(origin).map_err(|_| BackendError::Origin)?;
    let is_loopback = parsed
        .host_str()
        .is_some_and(|host| matches!(host, "localhost" | "127.0.0.1" | "::1"));
    if parsed.cannot_be_a_base()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || (parsed.scheme() != "https" && !(parsed.scheme() == "http" && is_loopback))
    {
        return Err(BackendError::Origin);
    }
    parsed.set_path("");
    Ok(parsed)
}

/// What the server did with a scope request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScopeUpgradeOutcome {
    /// A pending request now waits for the owner on the approval page.
    Requested(ScopeRequestResponse),
    /// The device already holds every scope that was asked for.
    AlreadyGranted,
}

/// Durable replay relay receipt.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReplayUploadOutcome {
    /// First completed upload.
    Accepted,
    /// Content-addressed replay was already present.
    AlreadyAccepted,
}

/// What this device is holding, offered before any of it is sent.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplayOffer<'a> {
    /// SHA-256 of the file, which is also how the server addresses it.
    pub digest: &'a str,
    /// Size on disk.
    pub bytes: u64,
    /// Platform the replay names, when the filename carried one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub platform_id: Option<&'a str>,
}

/// What the server wants done with an offered replay.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReplayOfferDecision {
    /// Send it.
    Want,
    /// Already stored; stop offering.
    Have,
    /// Refused for good; never offer this file again.
    Never,
    /// Nothing can vouch for the game yet, but something still might.
    Later,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReplayOfferResponse {
    decision: ReplayOfferDecision,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReplayUploadReceipt {
    outcome: ReplayUploadOutcome,
    digest: String,
    bytes: u64,
}

impl ScoutBackendClient {
    /// Construct a client for an HTTPS Scout origin or loopback HTTP in local development.
    ///
    /// # Errors
    ///
    /// Returns [`BackendError::Origin`] for non-origin URLs, insecure remote
    /// HTTP, or a client-construction failure.
    pub fn new(origin: &str) -> Result<Self, BackendError> {
        let parsed = backend_origin(origin)?;
        let http = Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(BackendError::Request)?;
        Ok(Self {
            http,
            origin: parsed,
        })
    }

    /// Normalized backend origin used to scope operating-system credentials.
    #[must_use]
    pub fn credential_scope(&self) -> &str {
        self.origin.as_str()
    }

    fn endpoint(&self, path: &str) -> Result<Url, BackendError> {
        self.origin.join(path).map_err(|_| BackendError::Origin)
    }

    /// Create a short-lived browser pairing request.
    ///
    /// # Errors
    ///
    /// Returns a typed transport or server-status error.
    pub async fn create_pairing(
        &self,
        request: &CreatePairingRequest,
    ) -> Result<CreatePairingResponse, BackendError> {
        self.http
            .post(self.endpoint("/api/scout-client/v1/pairings")?)
            .json(request)
            .send()
            .await
            .map_err(BackendError::Request)?
            .checked()
            .await?
            .json()
            .await
            .map_err(BackendError::Request)
    }

    /// Create a Scout Desktop pairing request, which asks the approver for
    /// both uploads and Explore chat and returns the code the approval page
    /// shows beside it. It is exchanged like any other pairing.
    ///
    /// # Errors
    ///
    /// Returns a typed transport or server-status error.
    pub async fn create_desktop_pairing(
        &self,
        request: &CreatePairingRequest,
    ) -> Result<PairingV2Response, BackendError> {
        self.http
            .post(self.endpoint(PAIRINGS_V2_PATH)?)
            .header(
                DESKTOP_CONTRACT_HEADER,
                DESKTOP_CONTRACT_VERSION.to_string(),
            )
            .json(request)
            .send()
            .await
            .map_err(BackendError::Request)?
            .checked()
            .await?
            .json()
            .await
            .map_err(BackendError::Request)
    }

    /// Ask this already paired device's owner to add `scopes` to it.
    ///
    /// The device keeps its id and token; only the owner's approval on the
    /// web changes what it may do.
    ///
    /// # Errors
    ///
    /// Returns a typed transport or server-status error.
    pub async fn request_scope_upgrade(
        &self,
        credential: &DeviceCredential,
        scopes: &[DeviceScope],
    ) -> Result<ScopeUpgradeOutcome, BackendError> {
        let response = self
            .http
            .post(self.endpoint(DEVICE_SCOPE_REQUESTS_PATH)?)
            .header(
                DESKTOP_CONTRACT_HEADER,
                DESKTOP_CONTRACT_VERSION.to_string(),
            )
            .bearer_auth(&credential.token)
            .json(&ScopeRequest {
                scopes: scopes.to_vec(),
            })
            .send()
            .await
            .map_err(BackendError::Request)?;
        if response.status() == StatusCode::CONFLICT {
            let body = response.text().await.map_err(BackendError::Request)?;
            return match serde_json::from_str::<DesktopApiError>(&body) {
                Ok(refusal) if refusal.error == DesktopApiErrorCode::ScopeAlreadyGranted => {
                    Ok(ScopeUpgradeOutcome::AlreadyGranted)
                }
                _ => Err(rejection(StatusCode::CONFLICT.as_u16(), body.trim())),
            };
        }
        response
            .checked()
            .await?
            .json()
            .await
            .map(ScopeUpgradeOutcome::Requested)
            .map_err(BackendError::Request)
    }

    /// Whether the server now lets this device use Explore.
    ///
    /// Reads the cheapest `explore` route. The server checks the scope before
    /// anything else about Explore, so any answer past `scope_required` means
    /// the scope is held, whatever else it says about access.
    ///
    /// # Errors
    ///
    /// Returns a typed transport or server-status error when the device is no
    /// longer authorized or the server could not answer.
    pub async fn explore_scope_granted(
        &self,
        credential: &DeviceCredential,
    ) -> Result<bool, BackendError> {
        let response = self
            .http
            .post(self.endpoint(EXPLORE_STATUS_PATH)?)
            .header(
                DESKTOP_CONTRACT_HEADER,
                DESKTOP_CONTRACT_VERSION.to_string(),
            )
            .bearer_auth(&credential.token)
            .json(&EmptyRequest {})
            .send()
            .await
            .map_err(BackendError::Request)?;
        let status = response.status();
        if status.is_success() {
            return Ok(true);
        }
        let body = response.text().await.unwrap_or_default();
        let refusal = serde_json::from_str::<DesktopApiError>(&body).ok();
        scope_granted_from_refusal(status, refusal.as_ref().map(|refusal| refusal.error))
            .ok_or_else(|| rejection(status.as_u16(), body.trim()))
    }

    /// Poll a pairing request exactly until approval or terminal state.
    ///
    /// # Errors
    ///
    /// Returns a typed transport or server-status error.
    pub async fn exchange_pairing(
        &self,
        pairing_id: Uuid,
        pairing_secret: &str,
    ) -> Result<ExchangePairingResponse, BackendError> {
        let response = self
            .http
            .post(self.endpoint(&format!(
                "/api/scout-client/v1/pairings/{pairing_id}/exchange"
            ))?)
            .json(&ExchangePairingRequest {
                pairing_secret: pairing_secret.to_owned(),
            })
            .send()
            .await
            .map_err(BackendError::Request)?;
        if response.status() == StatusCode::CONFLICT {
            return Ok(ExchangePairingResponse::Consumed);
        }
        response
            .checked()
            .await?
            .json()
            .await
            .map_err(BackendError::Request)
    }

    /// Deliver one bounded observation batch with the paired bearer token.
    ///
    /// # Errors
    ///
    /// Returns a typed transport or server-status error.
    pub async fn upload_observations(
        &self,
        credential: &DeviceCredential,
        batch: &ObservationBatch,
    ) -> Result<ObservationBatchReceipt, BackendError> {
        self.http
            .post(self.endpoint("/api/scout-client/v1/observations/batch")?)
            .bearer_auth(&credential.token)
            .json(batch)
            .send()
            .await
            .map_err(BackendError::Request)?
            .checked()
            .await?
            .json()
            .await
            .map_err(BackendError::Request)
    }

    /// Refresh the paired device's running build before sending observations.
    ///
    /// # Errors
    ///
    /// Returns a typed transport, server-status, or invalid-receipt error.
    pub async fn check_in(
        &self,
        credential: &DeviceCredential,
        app_version: &str,
    ) -> Result<u64, BackendError> {
        let receipt: CheckInResponse = self
            .http
            .post(self.endpoint("/api/scout-client/v1/check-ins")?)
            .bearer_auth(&credential.token)
            .json(&CheckInRequest {
                app_version: app_version.to_owned(),
                protocol_version: PROTOCOL_VERSION,
            })
            .send()
            .await
            .map_err(BackendError::Request)?
            .checked()
            .await?
            .json()
            .await
            .map_err(BackendError::Request)?;
        if !receipt.accepted {
            return Err(BackendError::CheckInReceipt);
        }
        Ok(receipt.next_sequence)
    }

    /// Post one product event. Crate-private on purpose: the only caller is
    /// [`crate::telemetry::UsageReporter`], which checks the opt-out gate, so
    /// no code path can send usage data around the user's choice.
    pub(crate) async fn send_usage_event(
        &self,
        credential: &DeviceCredential,
        body: &crate::telemetry::UsageEventBody,
    ) -> Result<(), BackendError> {
        let response = self
            .http
            .post(self.endpoint(crate::telemetry::USAGE_EVENTS_PATH)?)
            .bearer_auth(&credential.token)
            .json(body)
            .send()
            .await
            .map_err(BackendError::Request)?;
        if response.status().as_u16() == RATE_LIMITED_STATUS {
            return Err(BackendError::RateLimited {
                retry_after: retry_after(response.headers()),
            });
        }
        response.checked().await?;
        Ok(())
    }

    /// Revoke this bearer before removing it from the operating-system store.
    ///
    /// An unauthorized response means the credential is already unusable and
    /// is therefore safe to delete locally.
    ///
    /// # Errors
    ///
    /// Returns a typed transport, server-status, or invalid-receipt error.
    pub async fn revoke_device(&self, credential: &DeviceCredential) -> Result<(), BackendError> {
        let response = self
            .http
            .post(self.endpoint("/api/scout-client/v1/devices/current/revoke")?)
            .bearer_auth(&credential.token)
            .send()
            .await
            .map_err(BackendError::Request)?;
        if revocation_is_complete_without_receipt(response.status()) {
            return Ok(());
        }
        let receipt: RevokeDeviceResponse = response
            .checked()
            .await?
            .json()
            .await
            .map_err(BackendError::Request)?;
        if !receipt.revoked {
            return Err(BackendError::RevokeReceipt);
        }
        Ok(())
    }

    /// Stream one completed ROFL through the Scout backend relay.
    ///
    /// # Errors
    ///
    /// Returns a typed file, transport, or server-status error.
    /// Ask whether a replay is worth sending before sending any of it.
    ///
    /// Only the server can answer: it knows whether the file is already
    /// stored, whether anything can vouch for the game, and whether this
    /// account is over quota. Asking first turns a refusal into one small
    /// round trip instead of a multi-megabyte upload that is rejected before
    /// its body is read — the shape that reached this client as
    /// `502 Bad Gateway`, because the proxy saw the origin close underneath a
    /// request still being written.
    ///
    /// # Errors
    ///
    /// Returns a typed transport or server-status error.
    pub async fn offer_replay(
        &self,
        credential: &DeviceCredential,
        game_id: &str,
        offer: &ReplayOffer<'_>,
    ) -> Result<ReplayOfferDecision, BackendError> {
        let response: ReplayOfferResponse = self
            .http
            .post(self.endpoint(&format!("/api/scout-client/v1/replays/{game_id}/offer"))?)
            .bearer_auth(&credential.token)
            .json(offer)
            .send()
            .await
            .map_err(BackendError::Request)?
            .checked()
            .await?
            .json()
            .await
            .map_err(BackendError::Request)?;
        Ok(response.decision)
    }

    /// Stream one completed ROFL through the Scout backend relay.
    ///
    /// Call [`Self::offer_replay`] first: this sends the whole file, and the
    /// server's refusals happen before it reads any of it.
    ///
    /// # Errors
    ///
    /// Returns a typed file, transport, or server-status error.
    pub async fn upload_replay(
        &self,
        credential: &DeviceCredential,
        game_id: &str,
        digest: &str,
        platform_id: Option<&str>,
        path: &Path,
    ) -> Result<ReplayUploadOutcome, BackendError> {
        let file = tokio::fs::File::open(path)
            .await
            .map_err(BackendError::ReplayFile)?;
        let bytes = file
            .metadata()
            .await
            .map_err(BackendError::ReplayFile)?
            .len();
        let receipt: ReplayUploadReceipt = self
            .http
            .put(self.endpoint(&format!("/api/scout-client/v1/replays/{game_id}"))?)
            .bearer_auth(&credential.token)
            .header("Content-Type", "application/vnd.riot.rofl")
            .header("Content-Length", bytes)
            .header("X-Scout-SHA256", digest)
            // The route carries a bare game id, so the platform the replay
            // names would otherwise be lost and the server could not resolve
            // the canonical match id it needs to look the game up.
            .header(
                "X-Scout-Platform",
                platform_id.unwrap_or_default().to_owned(),
            )
            .body(reqwest::Body::from(file))
            .timeout(REPLAY_UPLOAD_TIMEOUT)
            .send()
            .await
            .map_err(BackendError::Request)?
            .checked()
            .await?
            .json()
            .await
            .map_err(BackendError::Request)?;
        if receipt.digest != digest || receipt.bytes != bytes {
            return Err(BackendError::ReplayReceipt);
        }
        Ok(receipt.outcome)
    }
}

/// Turns a non-success response into a [`BackendError::Rejected`].
///
/// `Response::error_for_status` discards the body, which is where Scout puts
/// the reason — "Replay is waiting for accepted match-history evidence from
/// this device" never reached a human because of it. Reading the body costs one
/// await and turns an opaque status into an actionable sentence.
trait CheckedResponse: Sized {
    /// Succeed on a 2xx, otherwise fail carrying the server's own message.
    fn checked(self) -> impl Future<Output = Result<Self, BackendError>> + Send;
}

impl CheckedResponse for reqwest::Response {
    async fn checked(self) -> Result<Self, BackendError> {
        let status = self.status();
        if status.is_success() {
            return Ok(self);
        }
        // A body we cannot read is not worth losing the status over.
        let message = self.text().await.unwrap_or_default();
        Err(rejection(status.as_u16(), message.trim()))
    }
}

/// The typed failure for a non-success answer: the upgrade refusal when the
/// status and body are exactly that, otherwise the server's own words.
fn rejection(status: u16, body: &str) -> BackendError {
    if status == CLIENT_UPGRADE_REQUIRED_STATUS
        && let Some(refusal) = ClientUpgradeRequired::from_body(body)
    {
        return BackendError::UpgradeRequired(refusal);
    }
    if status == RECORDING_REFUSED_STATUS
        && let Ok(refusal) = serde_json::from_str::<RecordingRefusal>(body)
        && refusal.error == "live_game_recording_refused"
    {
        return BackendError::RecordingRefused(refusal);
    }
    BackendError::Rejected {
        status,
        message: sanitize_detail(body),
    }
}

/// The status of a rate-limited answer.
pub const RATE_LIMITED_STATUS: u16 = 429;

/// A `Retry-After` given in whole seconds. The HTTP-date form is not used by
/// the Scout backend, so it reads as absent.
fn retry_after(headers: &reqwest::header::HeaderMap) -> Option<std::time::Duration> {
    headers
        .get(reqwest::header::RETRY_AFTER)?
        .to_str()
        .ok()?
        .trim()
        .parse::<u64>()
        .ok()
        .map(std::time::Duration::from_secs)
}

/// The status of a `live_game_recording_refused` answer.
pub const RECORDING_REFUSED_STATUS: u16 = 422;

/// Why the server refused a live game recording.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecordingRefusalReason {
    /// Over the payload cap.
    TooLarge,
    /// A key that names a player or other withheld data.
    ForbiddenKey,
    /// Not the allowlisted shape.
    InvalidShape,
}

impl RecordingRefusalReason {
    /// The reason as the server spells it.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::TooLarge => "too_large",
            Self::ForbiddenKey => "forbidden_key",
            Self::InvalidShape => "invalid_shape",
        }
    }
}

/// The server's typed refusal of one `live_game_recording`. It is terminal for
/// that observation: resending the same bytes can never succeed.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecordingRefusal {
    /// Always `live_game_recording_refused`; anything else is not this refusal.
    pub error: String,
    /// Why it was refused.
    pub reason: RecordingRefusalReason,
    /// The refused observation.
    pub observation_id: Uuid,
    /// A key name, path or size from the server; never a value.
    pub detail: String,
}

/// Scout backend boundary failure.
#[derive(Debug, Error)]
pub enum BackendError {
    /// Configured backend is not a safe origin.
    #[error("Scout backend must be an HTTPS origin (loopback HTTP is allowed for development)")]
    Origin,
    /// HTTP request or response decoding failed.
    #[error("Scout backend request failed: {0}")]
    Request(reqwest::Error),
    /// Server answered with a non-success status and said why.
    #[error("Scout backend returned HTTP {status}: {message}")]
    Rejected {
        /// The HTTP status the server answered with.
        status: u16,
        /// The server's own bounded explanation, empty when it gave none.
        message: String,
    },
    /// Server asked this device to slow down (HTTP 429), and when to retry
    /// when it said.
    #[error("Scout backend rate-limited this device")]
    RateLimited {
        /// The server's `Retry-After`, in whole seconds, when it sent one.
        retry_after: Option<std::time::Duration>,
    },
    /// Server refused this build as older than the minimum it supports.
    #[error(
        "Scout needs Scout Client {} or newer; update this app to keep reporting games",
        .0.minimum_version
    )]
    UpgradeRequired(ClientUpgradeRequired),
    /// Server refused one recording for good.
    #[error("Scout backend refused a live game recording: {}", .0.reason.as_str())]
    RecordingRefused(RecordingRefusal),
    /// Local replay could not be opened or inspected.
    #[error("local replay file could not be read: {0}")]
    ReplayFile(std::io::Error),
    /// Server acknowledged different replay metadata.
    #[error("Scout backend returned inconsistent replay metadata")]
    ReplayReceipt,
    /// Server returned a syntactically valid but negative check-in receipt.
    #[error("Scout backend did not accept the device check-in")]
    CheckInReceipt,
    /// Server returned a syntactically valid but negative revocation receipt.
    #[error("Scout backend did not revoke the device")]
    RevokeReceipt,
}

impl BackendError {
    /// The HTTP status this failure carried, if it reached a response at all.
    ///
    /// `None` distinguishes a transport failure — DNS, TLS, timeout — from a
    /// server that answered, which is a difference diagnostics must keep.
    #[must_use]
    pub fn status(&self) -> Option<u16> {
        match self {
            Self::Rejected { status, .. } => Some(*status),
            Self::RateLimited { .. } => Some(RATE_LIMITED_STATUS),
            Self::UpgradeRequired(_) => Some(CLIENT_UPGRADE_REQUIRED_STATUS),
            Self::RecordingRefused(_) => Some(RECORDING_REFUSED_STATUS),
            Self::Request(error) => error.status().map(|status| status.as_u16()),
            _ => None,
        }
    }

    /// The server's upgrade refusal, when this build is below its minimum.
    #[must_use]
    pub fn upgrade_required(&self) -> Option<&ClientUpgradeRequired> {
        match self {
            Self::UpgradeRequired(refusal) => Some(refusal),
            _ => None,
        }
    }

    /// The server's own explanation, when it gave one.
    #[must_use]
    pub fn server_message(&self) -> Option<&str> {
        match self {
            Self::Rejected { message, .. } if !message.is_empty() => Some(message),
            _ => None,
        }
    }

    /// Whether the server answered with its designed "retry later" rather than
    /// a failure: a late lobby binding is waiting for the match Workflow to
    /// commit its stages. The outbox resends the batch either way; this only
    /// decides that the attempt is not worth reporting as an error.
    #[must_use]
    pub fn is_designed_retry(&self) -> bool {
        match self {
            Self::Rejected { status, message }
                if *status == StatusCode::SERVICE_UNAVAILABLE.as_u16() =>
            {
                serde_json::from_str::<RejectionBody>(message)
                    .is_ok_and(|body| body.error == BINDING_RECONCILIATION_PENDING)
            }
            _ => false,
        }
    }

    /// Whether this failure is transient and safe to retry with backoff.
    ///
    /// Covers transport errors (offline, DNS, TLS, timeout), rate limits,
    /// request timeouts, and gateway/upstream unavailability (`502`, `503`,
    /// `504`, Cloudflare `52x`). Excludes HTTP `500` and unexpected `4xx`
    /// responses so server bugs and contract breaks still report immediately.
    #[must_use]
    pub const fn is_transient(&self) -> bool {
        matches!(
            self,
            Self::Request(_)
                | Self::RateLimited { .. }
                | Self::Rejected {
                    status: 408 | 429 | 502 | 503 | 504 | 520..=529,
                    ..
                }
        )
    }

    /// Whether the backend or edge proxy answered with a transient server-side
    /// outage status (`502`, `503`, `504`, `520..=529`).
    #[must_use]
    pub const fn is_transient_server_error(&self) -> bool {
        matches!(
            self,
            Self::Rejected {
                status: 502 | 503 | 504 | 520..=529,
                ..
            }
        )
    }

    /// Whether this replay should be deferred while the scan continues.
    #[must_use]
    pub fn replay_should_be_deferred(&self) -> bool {
        self.status()
            .and_then(|status| StatusCode::from_u16(status).ok())
            .is_some_and(replay_status_should_be_deferred)
    }

    /// Statuses that permanently reject one replay rather than the credential or service.
    #[must_use]
    pub fn terminal_replay_rejection_status(&self) -> Option<u16> {
        let status = StatusCode::from_u16(self.status()?).ok()?;
        matches!(
            status,
            StatusCode::BAD_REQUEST
                | StatusCode::FORBIDDEN
                | StatusCode::PAYLOAD_TOO_LARGE
                | StatusCode::UNSUPPORTED_MEDIA_TYPE
        )
        .then(|| status.as_u16())
    }
}

/// The `error` code of the server's 503 while a late binding is pending.
const BINDING_RECONCILIATION_PENDING: &str = "binding_reconciliation_pending";

/// The machine-readable part of a JSON rejection body.
#[derive(Deserialize)]
struct RejectionBody {
    error: String,
}

/// Read an Explore refusal for whether the scope is held: `Some(false)` only
/// for `scope_required`, `Some(true)` for any refusal the server reaches after
/// the scope check, and `None` for one that says nothing about scope
/// (unauthorized, rate limited, a server error).
fn scope_granted_from_refusal(
    status: StatusCode,
    error: Option<DesktopApiErrorCode>,
) -> Option<bool> {
    match (status, error) {
        (StatusCode::FORBIDDEN, Some(DesktopApiErrorCode::ScopeRequired)) => Some(false),
        (
            StatusCode::FORBIDDEN | StatusCode::SERVICE_UNAVAILABLE,
            Some(
                DesktopApiErrorCode::ExploreForbidden
                | DesktopApiErrorCode::FeatureDisabled
                | DesktopApiErrorCode::Unavailable
                | DesktopApiErrorCode::ReauthorizeRequired,
            ),
        )
        // The owner's web login expired after the scope check passed.
        | (StatusCode::UNAUTHORIZED, Some(DesktopApiErrorCode::ReauthorizeRequired)) => {
            Some(true)
        }
        _ => None,
    }
}

fn replay_status_should_be_deferred(status: StatusCode) -> bool {
    status == StatusCode::CONFLICT
}

fn revocation_is_complete_without_receipt(status: StatusCode) -> bool {
    status == StatusCode::UNAUTHORIZED
}

#[cfg(test)]
mod tests {
    use reqwest::StatusCode;

    use super::{
        BackendError, ScoutBackendClient, replay_status_should_be_deferred,
        revocation_is_complete_without_receipt, scope_granted_from_refusal,
    };
    use crate::desktop_api::DesktopApiErrorCode;

    #[test]
    fn a_typed_recording_refusal_is_recognised_and_other_422s_are_not() {
        let body = r#"{"error":"live_game_recording_refused","reason":"too_large","observationId":"4fa2a856-53af-42a4-85af-5cc085a942a3","detail":"2000000 bytes"}"#;
        assert!(matches!(
            super::rejection(422, body),
            BackendError::RecordingRefused(refusal)
                if refusal.reason == super::RecordingRefusalReason::TooLarge
        ));
        assert!(matches!(
            super::rejection(422, r#"{"error":"something_else"}"#),
            BackendError::Rejected { status: 422, .. }
        ));
        assert!(matches!(
            super::rejection(500, body),
            BackendError::Rejected { status: 500, .. }
        ));
    }

    #[test]
    fn an_expired_owner_login_means_the_scope_is_held() {
        assert_eq!(
            scope_granted_from_refusal(
                StatusCode::UNAUTHORIZED,
                Some(DesktopApiErrorCode::ReauthorizeRequired)
            ),
            Some(true)
        );
        assert_eq!(
            scope_granted_from_refusal(
                StatusCode::UNAUTHORIZED,
                Some(DesktopApiErrorCode::Unauthorized)
            ),
            None
        );
    }

    #[test]
    fn only_scope_required_means_the_scope_is_still_missing() {
        let forbidden = StatusCode::FORBIDDEN;
        assert_eq!(
            scope_granted_from_refusal(forbidden, Some(DesktopApiErrorCode::ScopeRequired)),
            Some(false)
        );
        // Past the scope check, whatever else the server says about Explore.
        assert_eq!(
            scope_granted_from_refusal(forbidden, Some(DesktopApiErrorCode::ExploreForbidden)),
            Some(true)
        );
        assert_eq!(
            scope_granted_from_refusal(
                StatusCode::SERVICE_UNAVAILABLE,
                Some(DesktopApiErrorCode::FeatureDisabled)
            ),
            Some(true)
        );
        // Before the scope check, or not a refusal at all: nothing is learned.
        assert_eq!(
            scope_granted_from_refusal(
                StatusCode::UNAUTHORIZED,
                Some(DesktopApiErrorCode::Unauthorized)
            ),
            None
        );
        assert_eq!(
            scope_granted_from_refusal(
                StatusCode::TOO_MANY_REQUESTS,
                Some(DesktopApiErrorCode::RateLimited)
            ),
            None
        );
        assert_eq!(
            scope_granted_from_refusal(StatusCode::BAD_GATEWAY, None),
            None
        );
    }

    #[test]
    fn defers_replay_conflicts_without_hiding_terminal_rejections() {
        assert!(replay_status_should_be_deferred(StatusCode::CONFLICT));
        assert!(!replay_status_should_be_deferred(StatusCode::BAD_REQUEST));
        assert!(!replay_status_should_be_deferred(
            StatusCode::PAYLOAD_TOO_LARGE
        ));
    }

    fn rejection(status: u16, message: &str) -> BackendError {
        BackendError::Rejected {
            status,
            message: message.to_owned(),
        }
    }

    #[test]
    fn only_a_pending_binding_503_is_a_designed_retry() {
        let pending = r#"{"error":"binding_reconciliation_pending","message":"Match pipeline NA1_1 is still applying binding-dependent stages; retry reconciliation"}"#;
        assert!(rejection(503, pending).is_designed_retry());
        // The same code on another status, another 503 body, or a body the
        // client truncated stays an ordinary failure.
        assert!(!rejection(500, pending).is_designed_retry());
        assert!(!rejection(503, r#"{"error":"scout_client_disabled"}"#).is_designed_retry());
        assert!(!rejection(503, "Service Unavailable").is_designed_retry());
        assert!(!rejection(503, &pending[..40]).is_designed_retry());
        assert!(!BackendError::ReplayReceipt.is_designed_retry());
    }

    #[test]
    fn a_426_upgrade_body_becomes_the_typed_refusal() {
        let error = super::rejection(
            426,
            r#"{"error":"client_upgrade_required","minimumVersion":"0.2.0"}"#,
        );
        assert_eq!(
            error
                .upgrade_required()
                .map(|refusal| refusal.minimum_version.as_str()),
            Some("0.2.0")
        );
        assert_eq!(error.status(), Some(426));
        assert!(!error.is_designed_retry());
        assert!(!error.replay_should_be_deferred());
        assert_eq!(error.terminal_replay_rejection_status(), None);
        assert_eq!(
            error.to_string(),
            "Scout needs Scout Client 0.2.0 or newer; update this app to keep reporting games"
        );
    }

    #[test]
    fn only_the_exact_upgrade_body_on_426_is_the_typed_refusal() {
        let upgrade = r#"{"error":"client_upgrade_required","minimumVersion":"0.2.0"}"#;
        // The same body on another status, or another 426 body, stays an
        // ordinary rejection carrying the server's words.
        for (status, body) in [
            (403, upgrade),
            (426, r#"{"error":"scout_client_disabled"}"#),
            (426, "Upgrade Required"),
        ] {
            let error = super::rejection(status, body);
            assert!(error.upgrade_required().is_none(), "{status} {body}");
            assert_eq!(error.status(), Some(status));
            assert_eq!(error.server_message(), Some(body));
        }
    }

    #[test]
    fn a_rejection_keeps_the_status_and_the_servers_own_words() {
        let error = rejection(
            409,
            "Replay is waiting for accepted match-history evidence from this device",
        );
        assert_eq!(error.status(), Some(409));
        assert_eq!(
            error.server_message(),
            Some("Replay is waiting for accepted match-history evidence from this device")
        );
        assert!(error.replay_should_be_deferred());
        assert_eq!(error.terminal_replay_rejection_status(), None);
    }

    #[test]
    fn a_rejection_classifies_the_same_way_a_transport_status_does() {
        assert_eq!(
            rejection(413, "").terminal_replay_rejection_status(),
            Some(413)
        );
        // The status that started all of this: neither deferrable nor
        // terminal, so the scan records it and carries on.
        let gateway = rejection(502, "Bad Gateway");
        assert!(!gateway.replay_should_be_deferred());
        assert_eq!(gateway.terminal_replay_rejection_status(), None);
        assert_eq!(gateway.status(), Some(502));
    }

    #[test]
    fn a_silent_server_leaves_no_message_to_report() {
        let error = rejection(500, "");
        assert_eq!(error.server_message(), None);
        assert_eq!(error.status(), Some(500));
    }

    #[test]
    fn credential_scope_uses_the_normalized_backend_origin() -> Result<(), BackendError> {
        let backend = ScoutBackendClient::new("https://scout.sjer.red/ignored/path")?;

        assert_eq!(backend.credential_scope(), "https://scout.sjer.red/");
        Ok(())
    }

    #[test]
    fn treats_an_unauthorized_revocation_as_already_complete() {
        assert!(revocation_is_complete_without_receipt(
            StatusCode::UNAUTHORIZED
        ));
        assert!(!revocation_is_complete_without_receipt(
            StatusCode::INTERNAL_SERVER_ERROR
        ));
    }

    #[test]
    fn classifies_transient_and_transient_server_errors() {
        for status in [408, 429] {
            let error = rejection(status, "try later");
            assert!(error.is_transient(), "HTTP {status} should be transient");
            assert!(
                !error.is_transient_server_error(),
                "HTTP {status} should not be a transient server error"
            );
        }

        for status in [502, 503, 504, 520, 522, 524, 529] {
            let error = rejection(status, "gateway unavailable");
            assert!(error.is_transient(), "HTTP {status} should be transient");
            assert!(
                error.is_transient_server_error(),
                "HTTP {status} should be a transient server error"
            );
        }

        for status in [400, 401, 403, 404, 422, 500, 501, 519, 530] {
            let error = rejection(status, "permanent failure");
            assert!(
                !error.is_transient(),
                "HTTP {status} should not be transient"
            );
            assert!(
                !error.is_transient_server_error(),
                "HTTP {status} should not be a transient server error"
            );
        }

        let rate_limited = BackendError::RateLimited {
            retry_after: Some(std::time::Duration::from_secs(10)),
        };
        assert!(rate_limited.is_transient());
        assert!(!rate_limited.is_transient_server_error());

        for non_transient in [
            BackendError::Origin,
            BackendError::ReplayReceipt,
            BackendError::CheckInReceipt,
            BackendError::RevokeReceipt,
            BackendError::UpgradeRequired(crate::protocol::ClientUpgradeRequired {
                error: crate::protocol::CLIENT_UPGRADE_REQUIRED_ERROR.to_owned(),
                minimum_version: "0.2.0".to_owned(),
            }),
        ] {
            assert!(!non_transient.is_transient());
            assert!(!non_transient.is_transient_server_error());
        }
    }

    #[tokio::test]
    async fn transport_request_errors_are_transient_but_not_server_errors()
    -> Result<(), Box<dyn std::error::Error>> {
        // Bind and immediately drop a loopback listener so connecting fails
        // deterministically without touching the network.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let origin = format!("http://{}", listener.local_addr()?);
        drop(listener);
        let client = ScoutBackendClient::new(&origin)?;
        let credential = crate::credentials::DeviceCredential {
            device_id: uuid::Uuid::new_v4(),
            token: "token".to_owned(),
        };
        let Err(error) = client.check_in(&credential, "0.1.0").await else {
            return Err("expected transport failure against closed loopback port".into());
        };
        assert!(matches!(error, BackendError::Request(_)));
        assert!(error.is_transient());
        assert!(!error.is_transient_server_error());
        Ok(())
    }
}
