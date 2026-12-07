//! JSON contract for native clients and the desktop host. Endpoints live under
//! `/v1/`. A client resumes a conversation after its last applied event sequence.
//! Send the same command ID and payload when retrying a transport failure.
#![forbid(unsafe_code)]
#![deny(missing_docs)]

pub use agent_chat_core::*;
mod attention;
pub use attention::*;
mod messaging;
pub use messaging::*;
use serde::{Deserialize, Serialize};

/// Maximum number of events returned by one replay request.
pub const EVENT_PAGE_SIZE: usize = 256;

/// Optional replay response header signaling a provider account-usage change.
pub const USAGE_REVISION_HEADER: &str = "x-agent-chat-usage-revision";

/// Maximum size of an uploaded file in bytes.
pub const MAX_ATTACHMENT_BYTES: usize = 16 * 1024 * 1024;

/// Per-conversation runtime status reported by a coordinator that supports independent workers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkerStatus {
    /// Conversation that owns this worker.
    pub chat_id: ChatId,
    /// Build of the serving coordinator.
    pub coordinator_build: String,
    /// Build pinned to this conversation, if a worker has been assigned.
    pub worker_build: Option<String>,
    /// Installed build for new workers and explicit upgrades.
    pub available_build: String,
    /// Whether this conversation's worker process is running.
    pub running: bool,
    /// Whether the pinned build differs from the installed build.
    pub upgrade_available: bool,
    /// Whether an explicit upgrade is currently safe.
    pub can_upgrade: bool,
    /// Whether the running worker supports scoped cancellation and queue holds.
    #[serde(default)]
    pub targeted_stop: bool,
}

/// Upgrade only if the chat still owns the exact worker the user inspected.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UpgradeWorker {
    /// Previously observed worker build.
    pub expected_build: String,
}

/// A chat matched by a history query.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryEntry {
    /// Conversation metadata.
    pub chat: ChatSummary,
    /// Whether the user pinned this conversation.
    pub pinned: bool,
    /// Whether the chat is archived.
    pub archived: bool,
    /// Whether this device has unread events.
    pub unread: bool,
    /// Host timestamp for sorting activity.
    pub updated_at: i64,
    /// Text excerpt around the result.
    pub snippet: String,
    /// Sequence to reveal when opening the result.
    pub sequence: u64,
}

/// Partial update to chat metadata.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ChatPatch {
    /// Replacement title.
    pub title: Option<String>,
    /// New pin state.
    pub pinned: Option<bool>,
    /// New archive state.
    pub archived: Option<bool>,
}

/// Unsent composer contents.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Draft {
    /// Editable text.
    pub text: String,
    /// Selected attachments and resources.
    pub parts: Vec<PromptPart>,
}

/// Branch from a provider-supported checkpoint.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ForkChat {
    /// Idempotency key.
    pub command_id: CommandId,
    /// Selected source event.
    pub sequence: u64,
    /// New conversation title.
    pub title: String,
}

/// Exchange a one-time host-displayed code for a device credential over TLS.
#[derive(Clone, Serialize, Deserialize)]
pub struct PairRequest {
    /// Active one-time pairing code.
    pub code: String,
    /// Friendly name for this authorized device.
    pub device_name: String,
}

/// Device-specific bearer credential returned once to the client.
#[derive(Clone, Serialize, Deserialize)]
pub struct PairResponse {
    /// Store in the platform credential store.
    pub token: String,
}

/// Authenticated host catalog. Identifiers belong to this host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostInfo {
    /// Display name of the execution machine.
    pub name: String,
    /// Workspaces this host makes available to authorized devices.
    pub projects: Vec<ProjectInfo>,
    /// Configured agent providers.
    pub providers: Vec<ProviderInfo>,
    /// Whether this host can create a chat without selecting a project.
    #[serde(default)]
    pub scratch_chats: bool,
}

/// A registered project directory.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectInfo {
    /// Pass this value when creating a chat.
    pub id: String,
    /// Label shown in the project picker.
    pub name: String,
}

/// Provider availability and advertised choices on this host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProviderInfo {
    /// Stable provider registry identifier.
    pub id: String,
    /// User-facing agent name.
    pub name: String,
    /// Whether the necessary executable is available.
    pub available: bool,
    /// Known model identifiers. An empty list leaves the CLI default in effect.
    pub models: Vec<String>,
    /// Supported operating modes.
    pub modes: Vec<String>,
}

/// Small projection for the chat list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatSummary {
    /// Host-local chat identity.
    pub id: ChatId,
    /// Title shown in the chat list.
    pub title: String,
    /// Project that contains this workspace.
    pub project_id: String,
    /// Provider owning the underlying agent session.
    pub provider_id: String,
    /// Last committed lifecycle state.
    pub status: TurnStatus,
}

/// Create a conversation and, by default, its isolated Git worktree.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CreateChat {
    /// Stable across retries of this same request.
    pub command_id: CommandId,
    /// Host project selected in the picker.
    pub project_id: String,
    /// Registered provider on that machine.
    pub provider_id: String,
    /// Initial title.
    pub title: String,
    /// Determines checkout ownership.
    #[serde(default)]
    pub workspace: WorkspaceMode,
    /// Optional provider-selected model.
    pub model: Option<String>,
    /// Optional provider mode.
    pub mode: Option<String>,
}

/// Create a chat in a private working directory allocated by the host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CreateScratch {
    /// Stable across retries of this same request.
    pub command_id: CommandId,
    /// Registered provider on this host.
    pub provider_id: String,
    /// Initial conversation title.
    pub title: String,
}

/// One intent sent to a specific chat.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatCommand {
    /// Reuse only for identical retries.
    pub id: CommandId,
    /// Operation to perform.
    pub action: Action,
}

/// Supported chat operations.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Action {
    /// Submit a typed prompt.
    Submit {
        /// Ordered composer contents.
        parts: Vec<PromptPart>,
    },
    /// Steer the current provider turn.
    Steer {
        /// Expected provider turn identity.
        turn_id: String,
        /// Ordered composer contents.
        parts: Vec<PromptPart>,
    },
    /// Send after the current turn completes.
    Enqueue {
        /// Ordered composer contents.
        parts: Vec<PromptPart>,
    },
    /// Replace one pending follow-up.
    EditQueued {
        /// Queue entry identity.
        id: String,
        /// Ordered composer contents.
        parts: Vec<PromptPart>,
    },
    /// Remove a queued follow-up.
    RemoveQueued {
        /// Queue entry identity.
        id: String,
    },
    /// Invoke a negotiated provider operation.
    Control {
        /// Operation and its parameters.
        control: ControlAction,
    },
    /// Submit a user message to the agent.
    Send {
        /// Full composer contents.
        text: String,
    },
    /// Stop the current turn on legacy clients.
    Stop,
    /// Stop only the observed host turn and hold queued follow-ups.
    StopTurn {
        /// Stable host turn identity, independent of the provider's turn ID.
        turn_id: TurnId,
    },
    /// Explicitly release a held follow-up queue.
    ResumeQueue,
    /// Answer one outstanding provider request.
    Answer {
        /// Must still refer to the outstanding decision.
        decision_id: DecisionId,
        /// One of the options actually offered.
        option_id: String,
    },
    /// Answer a provider question that explicitly accepts written text.
    Reply {
        /// Must still refer to the outstanding question.
        decision_id: DecisionId,
        /// User input to return to the provider.
        text: String,
    },
}

/// A command has been durably accepted by the host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CommandReceipt {
    /// The acknowledged client intent.
    pub id: CommandId,
    /// Event cursor associated with acceptance.
    pub sequence: u64,
}

/// Durable replay record. Sequences begin at one and increase within a chat.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecordedEvent {
    /// Stable within a chat, including across host restarts.
    pub sequence: u64,
    /// Event to apply once.
    pub event: ChatEvent,
}

/// Stable host API failure classification.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    /// Device credentials or pairing code were rejected.
    Unauthorized,
    /// Malformed or invalid user input.
    InvalidRequest,
    /// The named project, provider, or chat does not exist.
    NotFound,
    /// The operation conflicts with the persisted state.
    Conflict,
    /// The requested provider cannot currently perform the operation.
    Unavailable,
    /// Client and host do not have compatible protocol versions.
    UnsupportedVersion,
    /// The host could not complete an operation.
    Internal,
}

/// Error body accompanying an unsuccessful HTTP response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ErrorResponse {
    /// Machine-readable classification.
    pub code: ErrorCode,
    /// User-facing context with secrets removed.
    pub message: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v1_answer_is_stable_and_accepts_additive_fields() -> Result<(), serde_json::Error> {
        let wire = r#"{"id":"c1","action":{"type":"answer","decision_id":"d3","option_id":"deny"},"client_label":"phone"}"#;
        let command: ChatCommand = serde_json::from_str(wire)?;
        assert_eq!(
            command.action,
            Action::Answer {
                decision_id: DecisionId("d3".into()),
                option_id: "deny".into(),
            }
        );
        let encoded = serde_json::to_value(command)?;
        assert_eq!(encoded["action"]["type"], "answer");
        assert_eq!(encoded["id"], "c1");
        Ok(())
    }

    #[test]
    fn unknown_command_cannot_become_an_approval() {
        let invalid = r#"{"id":"c1","action":{"type":"approve_all"}}"#;
        assert!(serde_json::from_str::<ChatCommand>(invalid).is_err());
    }

    #[test]
    fn older_pending_questions_keep_their_fixed_choices() -> Result<(), serde_json::Error> {
        let question: PendingDecision = serde_json::from_str(
            r#"{"id":"d1","prompt":"Allow edit?","options":[{"id":"deny","label":"Deny"}]}"#,
        )?;
        assert!(!question.accepts_text);
        Ok(())
    }
}
