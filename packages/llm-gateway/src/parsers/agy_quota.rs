use prometheus_client::encoding::{EncodeLabelSet, EncodeLabelValue};
use serde_json::Value;

pub(crate) const FLAT_QUOTA_FIELDS: [&str; 4] = ["buckets", "quotaBuckets", "windows", "quotas"];

/// Shape of an intercepted Antigravity quota-related response for metrics.
/// All labels have a fixed vocabulary and carry no response values.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, EncodeLabelSet)]
pub struct AgyQuotaResponse {
    pub rpc: AgyQuotaRpc,
    pub status: AgyQuotaStatus,
    pub shape: AgyQuotaShape,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, EncodeLabelValue)]
pub enum AgyQuotaRpc {
    FetchAvailableModels,
    LoadCodeAssist,
    RetrieveUserQuota,
    RetrieveUserQuotaSummary,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, EncodeLabelValue)]
pub enum AgyQuotaStatus {
    Success,
    NotModified,
    RateLimited,
    ClientError,
    ServerError,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, EncodeLabelValue)]
pub enum AgyQuotaShape {
    Empty,
    NonObject,
    CliGroups,
    GroupedQuota,
    FlatQuota,
    ModelQuotaInfo,
    ModelList,
    PlanMetadata,
    OtherObject,
}

pub(crate) fn classify_quota_status(status: u16) -> AgyQuotaStatus {
    match status {
        200..=299 => AgyQuotaStatus::Success,
        304 => AgyQuotaStatus::NotModified,
        429 => AgyQuotaStatus::RateLimited,
        400..=499 => AgyQuotaStatus::ClientError,
        500..=599 => AgyQuotaStatus::ServerError,
        _ => AgyQuotaStatus::Other,
    }
}

pub(crate) fn classify_quota_shape(json: &Value, empty: bool) -> AgyQuotaShape {
    if empty {
        return AgyQuotaShape::Empty;
    }
    if !json.is_object() {
        return AgyQuotaShape::NonObject;
    }
    if json
        .pointer("/command/data/groups")
        .is_some_and(Value::is_array)
    {
        return AgyQuotaShape::CliGroups;
    }
    let quota_root = json.get("quotaSummary").unwrap_or(json);
    if quota_root.get("groups").is_some_and(Value::is_array) {
        return AgyQuotaShape::GroupedQuota;
    }
    if FLAT_QUOTA_FIELDS
        .iter()
        .any(|field| quota_root.get(field).is_some_and(Value::is_array))
    {
        return AgyQuotaShape::FlatQuota;
    }
    if let Some(models) = json.get("models") {
        let has_quota_info = |model: &Value| model.get("quotaInfo").is_some_and(Value::is_object);
        if models
            .as_object()
            .is_some_and(|entries| entries.values().any(has_quota_info))
            || models
                .as_array()
                .is_some_and(|entries| entries.iter().any(has_quota_info))
        {
            return AgyQuotaShape::ModelQuotaInfo;
        }
        if models.is_array() || models.is_object() {
            return AgyQuotaShape::ModelList;
        }
    }
    if ["paidTier", "currentTier", "availableCredits"]
        .iter()
        .any(|field| json.get(field).is_some())
    {
        return AgyQuotaShape::PlanMetadata;
    }
    AgyQuotaShape::OtherObject
}
