//! Subscription allowance reported by a host's signed-in provider.
use serde::{Deserialize, Serialize};

/// Whether the provider returned a new reading or a previous reading is shown.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UsageStatus {
    /// The signed-in provider returned these limits.
    Current,
    /// A refresh failed for the same verified account.
    Stale,
    /// A supported provider has no available allowance reading.
    Unavailable,
    /// This provider does not expose a supported subscription usage read.
    Unsupported,
}

/// One provider-reported allowance period, optionally scoped to a model.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct UsageWindow {
    /// Whether the provider considers this window active for the reading.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active: Option<bool>,
    /// Provider-specific surface restriction such as a distinct service bucket.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub surface: Option<String>,
    /// A model limit's provider-reported scope; absent for an account-wide limit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Provider-specific stable window key.
    pub id: String,
    /// Human-readable period and scope.
    pub label: String,
    /// Percentage already consumed, if the provider reports one.
    pub used_percent: Option<f64>,
    /// Reset time in Unix seconds, if known.
    pub resets_at: Option<u64>,
}

/// A host-local subscription reading without account identifiers or credentials.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ProviderUsage {
    /// Provider ID from the host registry.
    pub provider_id: String,
    /// Unix seconds of the last successful observation.
    pub observed_at: Option<u64>,
    /// Freshness or availability of this reading.
    pub status: UsageStatus,
    /// Only allowance windows present in the provider's response.
    pub windows: Vec<UsageWindow>,
    /// Public explanation for a stale or unavailable reading.
    pub message: Option<String>,
}
