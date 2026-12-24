use super::GatewayError;
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

/// A subscription host whose CONNECT traffic is passed on without being decrypted or recorded.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConnectPassthrough {
    pub host: String,
    pub reason: String,
    pub created_at: DateTime<Utc>,
}

#[async_trait]
pub trait PassthroughStore: Send + Sync {
    async fn list_passthroughs(&self) -> Result<Vec<ConnectPassthrough>, GatewayError>;
    async fn set_passthrough(
        &self,
        host: String,
        reason: String,
    ) -> Result<ConnectPassthrough, GatewayError>;
    async fn delete_passthrough(&self, host: &str) -> Result<(), GatewayError>;
}

/// Why a connection to a subscription host was passed on unrecorded.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UnrecordedReason {
    Passthrough,
    /// The CA's name constraints leave the host out, so clients would refuse its certificates.
    CaNotPermitted,
}

impl UnrecordedReason {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Passthrough => "passthrough",
            Self::CaNotPermitted => "ca_not_permitted",
        }
    }
}
