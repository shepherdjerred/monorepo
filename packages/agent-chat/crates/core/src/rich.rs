use crate::DecisionOption;
use serde::{Deserialize, Serialize};

/// What the provider explicitly needs from the person at a blocking request.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RequestKind {
    /// Older providers gave no structured reason.
    #[default]
    ResponseRequested,
    /// A shell command needs approval.
    ApproveCommand,
    /// A tool or permission change needs approval.
    ApproveAction,
    /// The provider submitted a plan for acceptance.
    ReviewPlan,
    /// A provider questionnaire is open.
    AnswerQuestion,
    /// A running command requested interactive input.
    CommandInput,
}

impl RequestKind {
    /// Actionable display text for this request.
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::ResponseRequested => "Response requested",
            Self::ApproveCommand => "Approve command",
            Self::ApproveAction => "Approve action",
            Self::ReviewPlan => "Review proposed plan",
            Self::AnswerQuestion => "Answer question",
            Self::CommandInput => "Provide command input",
        }
    }
}

/// Foreground state of a conversation, independent of its background work.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkState {
    /// Available for another prompt.
    #[default]
    Ready,
    /// The foreground turn is running.
    Working,
    /// The foreground turn explicitly awaits another operation.
    WaitingOnWork,
    /// An outstanding request has real response controls.
    WaitingForYou,
    /// A failure or uncertain delivery needs reconciliation.
    NeedsRecovery,
}

/// Unit of independently tracked provider work.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkKind {
    /// A delegated child agent.
    Child,
    /// A command that continues independently of its launching tool call.
    BackgroundCommand,
}

/// A provider-reported patch for a file in one tool invocation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FilePatch {
    /// File path as reported by the provider.
    pub path: String,
    /// Patch or before/after excerpt for this file only.
    pub patch: String,
}

/// Host-owned immutable attachment scoped to one chat.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AttachmentRef {
    /// Opaque storage identity.
    pub id: String,
    /// Original display name.
    pub name: String,
    /// Validated content type.
    pub mime: String,
    /// Number of bytes.
    pub size: u64,
}

/// A typed piece of composer input in display order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum PromptPart {
    /// Verbatim text.
    Text {
        /// Text to send.
        text: String,
    },
    /// An uploaded file.
    Attachment {
        /// Host-scoped reference.
        file: AttachmentRef,
    },
    /// A file from the chat workspace.
    Resource {
        /// Relative path within the host workspace.
        path: String,
    },
}

/// An editable follow-up waiting for an idle session.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QueuedPrompt {
    /// Stable queue identity.
    pub id: String,
    /// Ordered contents.
    pub parts: Vec<PromptPart>,
}

/// A provider-advertised session setting.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionOption {
    /// Native or ACP semantic category, independent of the provider's configuration ID.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    /// Provider setting identifier.
    pub id: String,
    /// Display name.
    pub label: String,
    /// Currently selected choice.
    pub value: String,
    /// Selections offered by the provider.
    pub choices: Vec<DecisionOption>,
}

/// Negotiated settings and operations for the selected session.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SessionCapabilities {
    /// The provider supports reopening an existing conversation by its session ID.
    pub resumable: bool,
    /// Editable provider settings.
    pub options: Vec<SessionOption>,
    /// Advertised slash commands.
    pub commands: Vec<String>,
    /// Accepted MIME types or media ranges.
    pub attachments: Vec<String>,
    /// Can steer a running turn.
    pub steer: bool,
    /// Can request native context compaction.
    pub compact: bool,
    /// Can fork a session at a supported checkpoint.
    pub fork: bool,
    /// Can inspect connected MCP servers.
    pub mcp: bool,
}

/// Category of provider activity.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActivityKind {
    /// A provider tool invocation.
    #[default]
    Tool,
    /// A provider-visible reasoning summary.
    Thought,
    /// Steps the agent intends to take.
    Plan,
    /// A delegated agent or subagent.
    Agent,
    /// A command or background task.
    Command,
    /// MCP server or tool inspection.
    Mcp,
    /// A context compaction operation.
    Compaction,
}

/// Latest state of one provider-owned activity record.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ActivityItem {
    /// Stable identity within this chat.
    pub id: String,
    /// Category of activity.
    pub kind: ActivityKind,
    /// Short display name.
    pub title: String,
    /// Provider-visible detail or output.
    pub body: String,
    /// Provider-reported lifecycle.
    pub status: String,
    /// Parent item when nested.
    pub parent_id: Option<String>,
    /// Associated provider turn.
    pub turn_id: Option<String>,
    /// Operations the provider allows on this item.
    pub actions: Vec<String>,
    /// Authoritative type of independent work, when identified.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub work: Option<WorkKind>,
    /// This activity explicitly blocks the foreground turn while active.
    pub waiting_on_work: bool,
    /// Patches scoped to this provider tool.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub patches: Vec<FilePatch>,
    /// Latest complete unified diff for the associated provider turn.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn_patch: Option<String>,
}

impl ActivityItem {
    /// Whether the provider explicitly reports this work as outstanding.
    #[must_use]
    pub fn is_active_work(&self) -> bool {
        matches!(
            self.status.to_ascii_lowercase().as_str(),
            "running"
                | "working"
                | "started"
                | "pending"
                | "pendinginit"
                | "pending_init"
                | "inprogress"
                | "in_progress"
                | "in-progress"
                | "queued"
                | "waiting"
                | "active"
                | "background"
                | "backgrounded"
                | "starting"
                | "paused"
        )
    }
}

/// A native provider session operation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ControlAction {
    /// Change a negotiated provider setting.
    SetOption {
        /// Setting identity.
        id: String,
        /// Selected choice.
        value: String,
    },
    /// Ask the provider to compact context.
    Compact,
    /// Inspect the provider's MCP connection state.
    InspectMcp,
    /// Send a supported operation to a provider activity.
    Task {
        /// Provider task identity.
        id: String,
        /// Operation the item advertises.
        operation: String,
    },
}

impl PromptPart {
    /// Displayable text for transcript projection and search.
    #[must_use]
    pub fn label(&self) -> &str {
        match self {
            Self::Text { text } => text,
            Self::Attachment { file } => &file.name,
            Self::Resource { path } => path,
        }
    }
}
