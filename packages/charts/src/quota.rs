//! Storage-quota enforcement for uploads.
//!
//! `CHARTS_QUOTA_BYTES` is the limit; a boolean flag in the first-party Flags
//! service decides whether an upload past it is refused or only reported. An
//! upload reads the flag only when it would exceed the limit, so Charts does
//! not depend on Flags below it. A flag that cannot be read accepts the upload:
//! refusing one blocks every deployment, including the ones that would fix it.
//! [`QuotaGate::watch_flag`] reads it on a timer as well, so an unreadable flag
//! raises an alert before an upload depends on it.
//! Nothing here deletes, hides or evicts a stored chart.

use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::error::AppError;
use crate::metrics::{AppMetrics, QuotaDecision};

pub const ENFORCEMENT_FLAG_KEY: &str = "charts-quota-enforcement-enabled";

/// The whole flag read, connection included. It runs while the upload holds the
/// data-dir lock, so it bounds how long an over-quota upload delays the next.
const FLAG_READ_TIMEOUT: Duration = Duration::from_secs(2);

/// How often the server checks that the flag is readable.
pub const FLAG_CHECK_PERIOD: Duration = Duration::from_secs(60);

/// An upload measured against the limit. `upload_bytes` is the received
/// archive's length, never a size the client declared.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct QuotaUsage {
    pub chart: String,
    pub used_bytes: u64,
    pub upload_bytes: u64,
    pub quota_bytes: u64,
}

impl QuotaUsage {
    /// Filling the quota exactly is allowed.
    pub fn exceeds_quota(&self) -> bool {
        self.used_bytes
            .checked_add(self.upload_bytes)
            .is_none_or(|total| total > self.quota_bytes)
    }
}

impl std::fmt::Display for QuotaUsage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "chart storage quota exceeded: {} is {} bytes, and {} of {} bytes are already used. \
             Nothing was stored. To accept uploads now, turn off the {ENFORCEMENT_FLAG_KEY} flag in \
             charts/prod and rerun the newest main pipeline; an older one is refused once a newer \
             build has published a chart. Then raise CHARTS_QUOTA_BYTES and the charts-data volume.",
            self.chart, self.upload_bytes, self.used_bytes, self.quota_bytes
        )
    }
}

/// Where the enforcement decision comes from.
#[derive(Clone, Debug)]
pub enum QuotaEnforcement {
    Fixed(bool),
    Flag(FlagSource),
}

impl QuotaEnforcement {
    /// Resolves the shared Flags bootstrap variables. Without
    /// `FEATURE_FLAGS_MODE=flags` the quota is only reported.
    pub fn from_bootstrap(
        mode: Option<&str>,
        url: Option<&str>,
        deployment: Option<&str>,
    ) -> Result<Self, AppError> {
        match mode {
            None | Some("disabled") => Ok(Self::Fixed(false)),
            Some("flags") => {
                let (Some(url), Some(deployment)) = (url, deployment) else {
                    return Err(AppError::Config(
                        "FEATURE_FLAGS_MODE=flags requires FLAGS_URL and FLAGS_DEPLOYMENT"
                            .to_owned(),
                    ));
                };
                Ok(Self::Flag(FlagSource::new(url, deployment)?))
            }
            Some(other) => Err(AppError::Config(format!(
                "invalid FEATURE_FLAGS_MODE '{other}': expected 'flags' or 'disabled'"
            ))),
        }
    }

    async fn decide(&self) -> QuotaDecision {
        let enabled = match self {
            Self::Fixed(enabled) => *enabled,
            Self::Flag(source) => match source.read().await {
                Ok(enabled) => enabled,
                Err(err) => {
                    tracing::error!(
                        error = ?err,
                        flag = ENFORCEMENT_FLAG_KEY,
                        "quota enforcement flag is unavailable; accepting the upload"
                    );
                    return QuotaDecision::AcceptedFlagUnavailable;
                }
            },
        };
        if enabled {
            QuotaDecision::Rejected
        } else {
            QuotaDecision::AcceptedEnforcementOff
        }
    }
}

/// Owns the limit, applies it to each upload and records every over-quota
/// decision. A store cannot be opened without one.
#[derive(Clone)]
pub struct QuotaGate {
    quota_bytes: u64,
    enforcement: QuotaEnforcement,
    metrics: AppMetrics,
}

impl QuotaGate {
    pub fn new(quota_bytes: u64, enforcement: QuotaEnforcement, metrics: AppMetrics) -> Self {
        Self {
            quota_bytes,
            enforcement,
            metrics,
        }
    }

    /// A gate that always refuses, for servers without a flag deployment.
    pub fn enforcing(quota_bytes: u64) -> Self {
        let metrics = AppMetrics::new(quota_bytes);
        Self::new(quota_bytes, QuotaEnforcement::Fixed(true), metrics)
    }

    pub fn quota_bytes(&self) -> u64 {
        self.quota_bytes
    }

    /// Reports whether this server can read the flag, and its value, now and every
    /// `period`. It measures this process's own access, so it runs in the
    /// server; no upload waits for it. Returns when no flag is configured.
    pub async fn watch_flag(self, period: Duration) {
        let QuotaEnforcement::Flag(source) = &self.enforcement else {
            return;
        };
        let mut last = None;
        loop {
            let read = source.read().await;
            let enabled = read.as_ref().ok().copied();
            self.metrics.record_quota_flag_read(enabled);
            if last.replace(enabled) != Some(enabled) {
                log_flag_state(&read);
            }
            tokio::time::sleep(period).await;
        }
    }

    pub async fn check(
        &self,
        chart: String,
        used_bytes: u64,
        upload_bytes: u64,
    ) -> Result<(), AppError> {
        let usage = QuotaUsage {
            chart,
            used_bytes,
            upload_bytes,
            quota_bytes: self.quota_bytes,
        };
        if !usage.exceeds_quota() {
            return Ok(());
        }
        let decision = self.enforcement.decide().await;
        self.metrics.record_quota_decision(decision);
        tracing::warn!(
            chart = %usage.chart,
            upload_bytes = usage.upload_bytes,
            used_bytes = usage.used_bytes,
            quota_bytes = usage.quota_bytes,
            decision = decision.as_str(),
            "chart upload exceeds the storage quota"
        );
        if decision == QuotaDecision::Rejected {
            return Err(AppError::QuotaExceeded(usage));
        }
        Ok(())
    }
}

fn log_flag_state(read: &Result<bool, reqwest::Error>) {
    match read {
        Ok(enabled) => tracing::info!(enabled, "quota enforcement flag read"),
        Err(err) => tracing::warn!(error = ?err, "quota enforcement flag is not readable"),
    }
}

/// Credentialless reader of [`ENFORCEMENT_FLAG_KEY`] (`POST /v1/evaluate`).
#[derive(Clone, Debug)]
pub struct FlagSource {
    endpoint: reqwest::Url,
    deployment: String,
}

#[derive(Serialize)]
struct EvaluateRequest<'a> {
    deployment: &'a str,
    key: &'a str,
}

#[derive(Deserialize)]
struct EvaluateResponse {
    enabled: bool,
}

impl FlagSource {
    fn new(base_url: &str, deployment: &str) -> Result<Self, AppError> {
        let endpoint = reqwest::Url::parse(base_url)
            .and_then(|url| url.join("/v1/evaluate"))
            .map_err(|err| AppError::Config(format!("invalid FLAGS_URL: {err}")))?;
        Ok(Self {
            endpoint,
            deployment: deployment.to_owned(),
        })
    }

    /// Builds its client here, not at startup: that fails on a host without CA
    /// certificates, which must not stop Charts from serving.
    async fn read(&self) -> Result<bool, reqwest::Error> {
        let client = reqwest::Client::builder()
            .timeout(FLAG_READ_TIMEOUT)
            .build()?;
        let response = client
            .post(self.endpoint.clone())
            .json(&EvaluateRequest {
                deployment: &self.deployment,
                key: ENFORCEMENT_FLAG_KEY,
            })
            .send()
            .await?
            .error_for_status()?;
        Ok(response.json::<EvaluateResponse>().await?.enabled)
    }
}

#[cfg(test)]
mod tests {
    use super::{QuotaEnforcement, QuotaUsage};

    fn usage(used_bytes: u64, upload_bytes: u64) -> QuotaUsage {
        QuotaUsage {
            chart: "apps@1.0.0".to_owned(),
            used_bytes,
            upload_bytes,
            quota_bytes: 100,
        }
    }

    #[test]
    fn only_bytes_past_the_limit_exceed_it() {
        assert!(!usage(60, 40).exceeds_quota());
        assert!(usage(60, 41).exceeds_quota());
        assert!(usage(200, 1).exceeds_quota());
        assert!(usage(u64::MAX, 1).exceeds_quota());
    }

    #[test]
    fn bootstrap_is_explicit() {
        let resolve = |mode, url, deployment| {
            QuotaEnforcement::from_bootstrap(mode, url, deployment).map_err(|err| err.to_string())
        };
        for mode in [None, Some("disabled")] {
            assert!(matches!(
                resolve(mode, None, None),
                Ok(QuotaEnforcement::Fixed(false))
            ));
        }
        assert!(matches!(
            resolve(
                Some("flags"),
                Some("http://flags:7361"),
                Some("charts/prod")
            ),
            Ok(QuotaEnforcement::Flag(_))
        ));
        assert!(resolve(Some("flags"), Some("http://flags:7361"), None).is_err());
        assert!(resolve(Some("flags"), Some("not a url"), Some("charts/prod")).is_err());
        assert!(resolve(Some("on"), None, None).is_err());
    }
}
