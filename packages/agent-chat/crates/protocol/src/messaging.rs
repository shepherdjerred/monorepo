//! Chat-scoped messaging and explicitly linked host identities.
use crate::TurnStatus;
use serde::{Deserialize, Serialize};

/// A managed, unarchived destination on this or a directly linked host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentChatInfo {
    /// Stable host ID and conversation ID, separated by a slash.
    pub address: String,
    /// User-assigned chat title.
    pub title: String,
    /// Registered project name.
    pub project: String,
    /// Provider identifier.
    pub provider: String,
    /// Current turn state.
    pub status: TurnStatus,
    /// Foreground projection computed from the same committed host events as the inbox.
    pub state: crate::WorkState,
    /// User-facing reason for a decision or required recovery.
    pub reason: String,
    /// Classification of an explicit provider interaction.
    pub request: Option<crate::RequestKind>,
    /// Number of active delegated agents.
    pub children: usize,
    /// Number of active background commands.
    pub commands: usize,
    /// Provider turn identity observed for guarded steering.
    pub turn: Option<String>,
    /// Whether the live session currently supports steering.
    pub can_steer: bool,
}
/// An idempotent request from the calling agent to another managed chat.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentSend {
    /// Caller-generated key; repeated submissions must carry identical payloads.
    pub key: String,
    /// Full host/chat address.
    pub to: String,
    /// Plain-text message.
    pub text: String,
    /// Use native in-turn steering instead of queuing a follow-up.
    #[serde(default)]
    pub steer: bool,
    /// Required native turn identity when steering.
    pub expected_turn: Option<String>,
}
/// Observed delivery phase.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MessageStatus {
    /// Stored on the sending host; the destination has not accepted it.
    Outbox,
    /// Accepted in the destination's pending agent batch.
    Queued,
    /// A provider write is in progress.
    Dispatching,
    /// Input was handed to the provider session.
    Delivered,
    /// The requested delivery was refused.
    Rejected,
    /// An external write may have occurred. Automatic retransmission is unsafe.
    Unconfirmed,
}
/// A durable message view. Its sequence is local to the queried mailbox.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentMessage {
    /// Globally unique message identity.
    pub id: String,
    /// Original submission key.
    pub key: String,
    /// Authenticated origin address.
    pub from: String,
    /// Intended destination address.
    pub to: String,
    /// Immutable text.
    pub text: String,
    /// Whether a native steer was requested.
    pub steer: bool,
    /// Last known delivery status.
    pub status: MessageStatus,
    /// Local cursor for mailbox pagination.
    pub sequence: u64,
    /// Optional explicit rejection or recovery detail.
    pub detail: Option<String>,
}
/// A host the user explicitly linked for chat messaging.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LinkedHost {
    /// Stable ID derived from the pinned host identity.
    pub id: String,
    /// Display name.
    pub name: String,
    /// Reachable HTTPS origin.
    pub url: String,
    /// SHA-256 of the host's leaf certificate.
    pub certificate_sha256: String,
}
/// Short-lived host-to-host invitation issued by a desktop user.
#[derive(Clone, Serialize, Deserialize)]
pub struct LinkInvite {
    /// Granting host identity.
    pub host_id: String,
    /// Granting host name.
    pub name: String,
    /// Certificate to pin for the invitation.
    pub certificate_sha256: String,
    /// One-use enrollment code.
    pub code: String,
    /// Current server port.
    pub port: u16,
}
/// Complete enrollment with a separate authenticated peer capability.
#[derive(Clone, Serialize, Deserialize)]
pub struct LinkPeer {
    /// Inviting host HTTPS origin.
    pub url: String,
    /// Inviting host certificate fingerprint.
    pub certificate_sha256: String,
    /// One-use enrollment code received from that host.
    pub code: String,
    /// Local host HTTPS origin reachable from the inviter.
    pub return_url: String,
}
