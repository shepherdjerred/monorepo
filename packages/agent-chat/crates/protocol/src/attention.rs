use crate::{ChatSummary, RequestKind, WorkState};
use serde::{Deserialize, Serialize};

/// Current foreground or independent work on one authenticated host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatAttention {
    /// Conversation identity and current turn status.
    pub chat: ChatSummary,
    /// Registered project's display name.
    pub project: String,
    /// Provider's display name.
    pub agent: String,
    /// Current foreground state, independent of connectivity.
    pub state: WorkState,
    /// Classification of an outstanding human request.
    pub request: Option<RequestKind>,
    /// Pending question or durable recovery reason.
    pub reason: String,
    /// Exact actionable event to reveal or acknowledge.
    pub sequence: u64,
    /// Provider-reported active children.
    pub children: usize,
    /// Provider-reported background commands.
    pub commands: usize,
}

impl ChatAttention {
    /// Whether the user has an action to take.
    #[must_use]
    pub const fn needs_you(&self) -> bool {
        matches!(
            self.state,
            WorkState::WaitingForYou | WorkState::NeedsRecovery
        )
    }
}
