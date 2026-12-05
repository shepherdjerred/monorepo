//! Conversation events and their deterministic projection into a visible chat.
//!
//! ```
//! use agent_chat_core::{ChatEvent, ChatState, Role, StateError};
//! let mut chat = ChatState::default();
//! chat.apply(&ChatEvent::AssistantDelta { text: "Hello".into() })?;
//! chat.apply(&ChatEvent::AssistantDelta { text: " there.".into() })?;
//! assert_eq!(chat.messages.len(), 1);
//! assert_eq!(chat.messages[0].role, Role::Assistant);
//! assert_eq!(chat.messages[0].text, "Hello there.");
//! # Ok::<(), StateError>(())
//! ```
#![forbid(unsafe_code)]
#![deny(missing_docs)]

use serde::{Deserialize, Serialize};
use std::fmt;
mod rich;
pub use rich::*;
mod usage;
pub use usage::*;

macro_rules! identifier {
    ($name:ident, $doc:literal) => {
        #[doc = $doc]
        #[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
        #[serde(transparent)]
        pub struct $name(#[doc = "Opaque identifier."] pub String);

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                self.0.fmt(f)
            }
        }
    };
}

identifier!(ChatId, "Identity of a conversation on one host.");
identifier!(TurnId, "Identity of one agent turn.");
identifier!(DecisionId, "Identity of one pending interaction.");
identifier!(
    ProviderSessionId,
    "Session reference in the provider's own namespace."
);
identifier!(
    CommandId,
    "Client-generated idempotency key. Retain across retries."
);

impl CommandId {
    /// Allocate a fresh identity for a new user intent.
    #[must_use]
    pub fn new() -> Self {
        Self(uuid::Uuid::new_v4().to_string())
    }
}

impl Default for CommandId {
    fn default() -> Self {
        Self::new()
    }
}

/// Work in an isolated Git checkout unless the user selects the existing folder.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceMode {
    /// Create a new worktree for this chat.
    #[default]
    Worktree,
    /// Use the registered project directory.
    Existing,
}

/// Source of a transcript entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    /// A person using a client.
    User,
    /// Text produced by the agent.
    Assistant,
    /// Tool activity reported by the provider.
    Tool,
    /// Session lifecycle or diagnostic information.
    System,
}

/// A rendered transcript entry, reconstructed from durable host events.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Message {
    /// Origin of the content.
    pub role: Role,
    /// Verbatim text, including significant whitespace.
    pub text: String,
}

/// One provider-defined option in a blocking interaction.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DecisionOption {
    /// Opaque value to return to the provider.
    pub id: String,
    /// Provider-supplied display label.
    pub label: String,
}

/// A request for a human reply. The host retains it across client disconnects.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingDecision {
    /// Structured reason supplied by the provider.
    #[serde(default)]
    pub kind: RequestKind,
    /// Unique within a chat.
    pub id: DecisionId,
    /// Question or action to authorize.
    pub prompt: String,
    /// Choices the provider accepts for this request.
    pub options: Vec<DecisionOption>,
    /// Whether this particular question accepts a written answer.
    /// Previously recorded choice-only requests retain their original behavior.
    #[serde(default)]
    pub accepts_text: bool,
    /// Maximum Unicode character count when the provider imposes a limit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_reply_chars: Option<u32>,
}

impl PendingDecision {
    /// Check this question's reply contract while preserving the original text.
    ///
    /// # Errors
    /// Returns an error for choice-only requests, blank replies, or an answer
    /// exceeding the provider's limit.
    pub fn validate_reply(&self, text: &str) -> Result<(), StateError> {
        if !self.accepts_text {
            return Err(StateError::ChoiceRequired);
        }
        if text.trim().is_empty() {
            return Err(StateError::EmptyReply);
        }
        if let Some(limit) = self.max_reply_chars
            && text.chars().count() > limit as usize
        {
            return Err(StateError::ReplyTooLong { limit });
        }
        Ok(())
    }
}

/// Host-observed lifecycle, independent of client connectivity.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TurnStatus {
    /// Ready for the next message.
    #[default]
    Idle,
    /// A turn is in progress.
    Running,
    /// The agent is blocked on a human response.
    Waiting {
        /// Identity of the outstanding decision.
        decision_id: DecisionId,
    },
    /// The host observed an interruption.
    Interrupted {
        /// Explanation suitable for the user.
        reason: String,
    },
    /// The host cannot establish whether an external operation took effect.
    Unconfirmed {
        /// Explanation of the ambiguous operation.
        reason: String,
    },
}

/// One durable, ordered change to the conversation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ChatEvent {
    /// Full ordered snapshot of the pending queue.
    QueueChanged {
        /// Current pending prompts.
        queue: Vec<QueuedPrompt>,
        /// Whether delivery is held until the user explicitly resumes it.
        #[serde(default)]
        paused: bool,
    },
    /// Accepted typed input.
    PromptSubmitted {
        /// Ordered composer contents.
        parts: Vec<PromptPart>,
    },
    /// Capabilities negotiated with the active provider.
    Capabilities {
        /// Current choices and controls.
        capabilities: SessionCapabilities,
    },
    /// Insert or update a provider activity.
    Activity {
        /// Latest activity state.
        item: ActivityItem,
    },
    /// Provider token usage.
    Context {
        /// Current context size.
        used: u64,
        /// Context limit when reported.
        capacity: Option<u64>,
    },
    /// Identity used for native steer.
    ProviderTurn {
        /// Provider turn identifier.
        id: String,
    },
    /// The provider declined an operation.
    ControlFailed {
        /// Error suitable for display.
        reason: String,
    },
    /// Accepted user message.
    UserMessage {
        /// User input.
        text: String,
    },
    /// The host began processing a turn.
    TurnStarted {
        /// Stable turn identity.
        turn_id: TurnId,
    },
    /// Next fragment of the agent's response.
    AssistantDelta {
        /// Append exactly, without trimming or inserting separators.
        text: String,
    },
    /// Human-readable tool activity.
    ToolActivity {
        /// Tool description.
        text: String,
    },
    /// Agent needs a response.
    DecisionRequested {
        /// Full question and supported choices.
        decision: PendingDecision,
    },
    /// The host accepted a decision.
    DecisionAnswered {
        /// The request that was answered.
        decision_id: DecisionId,
        /// Selected provider option.
        option_id: String,
    },
    /// A user wrote an answer to an open-ended provider question.
    DecisionReplied {
        /// The question that was answered.
        decision_id: DecisionId,
        /// Verbatim user reply.
        text: String,
    },
    /// The provider withdrew an outstanding interaction.
    DecisionWithdrawn {
        /// The withdrawn request.
        decision_id: DecisionId,
    },
    /// A turn completed.
    TurnFinished,
    /// Work ended unexpectedly.
    Interrupted {
        /// Explanation of the interruption.
        reason: String,
    },
    /// Delivery was attempted but the outcome cannot be proved.
    DeliveryUnconfirmed {
        /// Uncertainty to disclose before another submission.
        reason: String,
    },
    /// Informational lifecycle event.
    Notice {
        /// Display text.
        text: String,
        /// A person reviewed the failure recorded at this event position.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        resolved_recovery: Option<u64>,
    },
}

/// Result of replaying the host's committed events for one chat.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ChatState {
    /// Latest complete cumulative diff per provider turn. Empty diffs retract earlier changes.
    pub turn_patches: std::collections::BTreeMap<String, String>,
    /// Each completed turn's final event position, eligible for native branching.
    pub checkpoints: Vec<u64>,
    /// Last applied sequence position.
    pub sequence: u64,
    /// Sequence at which each message first appeared.
    pub message_sequences: Vec<u64>,
    /// Most recent event to change each transcript entry.
    pub message_revisions: Vec<u64>,
    /// Typed inputs keyed by transcript sequence.
    pub prompt_parts: std::collections::BTreeMap<u64, Vec<PromptPart>>,
    /// Current native session capabilities.
    pub capabilities: SessionCapabilities,
    /// Provider items in first-seen order, updated in place.
    pub activity: Vec<ActivityItem>,
    /// First event position for each activity item.
    pub activity_sequences: Vec<u64>,
    /// Most recent event to change each activity entry.
    pub activity_revisions: Vec<u64>,
    /// Provider-reported used and maximum context size.
    pub context: Option<(u64, Option<u64>)>,
    /// Provider identity for the active turn.
    pub provider_turn: Option<String>,
    /// Follow-ups awaiting delivery.
    pub queue: Vec<QueuedPrompt>,
    /// Whether queued follow-ups are held after a Stop.
    pub queue_paused: bool,
    /// Ordered transcript entries.
    pub messages: Vec<Message>,
    /// Latest observed turn status.
    pub status: TurnStatus,
    /// Current recovery event, used to guard a human acknowledgment across devices.
    pub recovery_sequence: Option<u64>,
    /// Outstanding question, if any.
    pub pending: Option<PendingDecision>,
    /// Transcript position of the outstanding request, including after event replay.
    pub pending_sequence: Option<u64>,
    /// Identity of the active host turn, when one is running.
    pub turn_id: Option<TurnId>,
    activity_index: std::collections::HashMap<String, usize>,
    turn_started_sequence: u64,
    append_to_assistant: bool,
}

/// Violation of the ordered event contract.
#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum StateError {
    /// A second question replaced an unanswered one.
    #[error("another decision is already pending")]
    AlreadyWaiting,
    /// The decision belongs to an earlier or different question.
    #[error("the requested decision is no longer pending")]
    StaleDecision,
    /// The choice was not offered.
    #[error("the selected option is not available for this decision")]
    UnknownOption,
    /// A written answer was sent to a choice-only request.
    #[error("this request only accepts the offered choices")]
    ChoiceRequired,
    /// Written answers must contain non-whitespace text.
    #[error("the answer is empty")]
    EmptyReply,
    /// The provider limits the length of an answer to this question.
    #[error("the answer exceeds the {limit}-character limit")]
    ReplyTooLong {
        /// Provider-defined maximum number of Unicode characters.
        limit: u32,
    },
}

impl ChatState {
    /// Project the foreground independently of background activity.
    #[must_use]
    pub fn work_state(&self) -> WorkState {
        match self.status {
            TurnStatus::Idle => WorkState::Ready,
            TurnStatus::Waiting { .. } => WorkState::WaitingForYou,
            TurnStatus::Interrupted { .. } | TurnStatus::Unconfirmed { .. } => {
                WorkState::NeedsRecovery
            }
            TurnStatus::Running
                if self
                    .activity
                    .iter()
                    .zip(&self.activity_sequences)
                    .any(|(item, seq)| {
                        *seq >= self.turn_started_sequence
                            && item.waiting_on_work
                            && item.is_active_work()
                    }) =>
            {
                WorkState::WaitingOnWork
            }
            TurnStatus::Running => WorkState::Working,
        }
    }

    fn active_work(&self, kind: WorkKind) -> usize {
        self.activity
            .iter()
            .filter(|item| item.work == Some(kind) && item.is_active_work())
            .count()
    }

    /// Number of provider-identified child agents still active.
    #[must_use]
    pub fn active_children(&self) -> usize {
        self.active_work(WorkKind::Child)
    }

    /// Number of provider-identified background commands still active.
    #[must_use]
    pub fn active_commands(&self) -> usize {
        self.active_work(WorkKind::BackgroundCommand)
    }
    fn decision(&self, id: &DecisionId) -> Result<&PendingDecision, StateError> {
        self.pending
            .as_ref()
            .filter(|pending| &pending.id == id)
            .ok_or(StateError::StaleDecision)
    }

    fn finish_decision(&mut self, role: Role, text: &str) {
        self.push(role, text);
        self.pending = None;
        self.pending_sequence = None;
        self.status = TurnStatus::Running;
    }

    fn push(&mut self, role: Role, text: &str) {
        self.message_sequences.push(self.sequence + 1);
        self.message_revisions.push(self.sequence + 1);
        self.messages.push(Message {
            role,
            text: text.to_owned(),
        });
    }

    /// Apply one event in sequence. Clients must deduplicate by event sequence before applying.
    ///
    /// # Errors
    /// Returns a typed error for a conflicting decision or an answer to an unknown option.
    pub fn apply(&mut self, event: &ChatEvent) -> Result<(), StateError> {
        match event {
            ChatEvent::QueueChanged { queue, paused } => {
                self.queue.clone_from(queue);
                self.queue_paused = *paused;
            }
            ChatEvent::Capabilities { capabilities } => self.capabilities.clone_from(capabilities),
            ChatEvent::Context { used, capacity } => self.context = Some((*used, *capacity)),
            ChatEvent::ProviderTurn { id } => self.provider_turn = Some(id.clone()),
            ChatEvent::ControlFailed { reason } => self.push(Role::System, reason),
            ChatEvent::PromptSubmitted { parts } => {
                self.push(
                    Role::User,
                    &parts
                        .iter()
                        .map(PromptPart::label)
                        .collect::<Vec<_>>()
                        .join("\n"),
                );
                self.prompt_parts.insert(self.sequence + 1, parts.clone());
            }
            ChatEvent::Activity { item } => {
                if let (Some(turn), Some(patch)) = (&item.turn_id, &item.turn_patch) {
                    self.turn_patches.insert(turn.clone(), patch.clone());
                }
                if let Some(&index) = self.activity_index.get(&item.id) {
                    self.activity[index].clone_from(item);
                    self.activity_revisions[index] = self.sequence + 1;
                } else {
                    self.append_to_assistant = false;
                    self.activity_index
                        .insert(item.id.clone(), self.activity.len());
                    self.activity_sequences.push(self.sequence + 1);
                    self.activity_revisions.push(self.sequence + 1);
                    self.activity.push(item.clone());
                }
            }
            ChatEvent::UserMessage { text } => self.push(Role::User, text),
            ChatEvent::TurnStarted { turn_id } => {
                if self.pending.is_some() {
                    return Err(StateError::AlreadyWaiting);
                }
                self.turn_id = Some(turn_id.clone());
                self.turn_started_sequence = self.sequence + 1;
                self.status = TurnStatus::Running;
            }
            ChatEvent::AssistantDelta { text } => {
                if self.append_to_assistant
                    && let Some(message) = self.messages.last_mut()
                {
                    message.text.push_str(text);
                    if let Some(revision) = self.message_revisions.last_mut() {
                        *revision = self.sequence + 1;
                    }
                } else {
                    self.push(Role::Assistant, text);
                }
            }
            ChatEvent::ToolActivity { text } => self.push(Role::Tool, text),
            ChatEvent::Notice {
                text,
                resolved_recovery,
            } => {
                if resolved_recovery.is_some() && *resolved_recovery == self.recovery_sequence {
                    self.status = TurnStatus::Idle;
                    self.recovery_sequence = None;
                }
                self.push(Role::System, text);
            }
            ChatEvent::DecisionRequested { decision } => {
                if self.pending.is_some() {
                    return Err(StateError::AlreadyWaiting);
                }
                self.status = TurnStatus::Waiting {
                    decision_id: decision.id.clone(),
                };
                self.pending = Some(decision.clone());
                self.pending_sequence = Some(self.sequence + 1);
                self.push(Role::System, &decision.prompt);
            }
            ChatEvent::DecisionAnswered {
                decision_id,
                option_id,
            } => {
                let option = self
                    .decision(decision_id)?
                    .options
                    .iter()
                    .find(|option| option.id == *option_id)
                    .ok_or(StateError::UnknownOption)?;
                let text = option.label.clone();
                self.finish_decision(Role::User, &text);
            }
            ChatEvent::DecisionReplied { decision_id, text } => {
                self.decision(decision_id)?.validate_reply(text)?;
                self.finish_decision(Role::User, text);
            }
            ChatEvent::DecisionWithdrawn { decision_id } => {
                self.decision(decision_id)?;
                self.finish_decision(Role::System, "The agent withdrew this request.");
            }
            ChatEvent::TurnFinished => {
                self.checkpoints.push(self.sequence + 1);
                self.turn_id = None;
                self.provider_turn = None;
                self.pending = None;
                self.pending_sequence = None;
                self.status = TurnStatus::Idle;
            }
            ChatEvent::Interrupted { reason } | ChatEvent::DeliveryUnconfirmed { reason } => {
                self.recovery_sequence = Some(self.sequence + 1);
                self.turn_id = None;
                self.provider_turn = None;
                self.pending = None;
                self.pending_sequence = None;
                self.status = if matches!(event, ChatEvent::Interrupted { .. }) {
                    TurnStatus::Interrupted {
                        reason: reason.clone(),
                    }
                } else {
                    TurnStatus::Unconfirmed {
                        reason: reason.clone(),
                    }
                };
                self.push(Role::System, reason);
            }
        }
        if !matches!(
            self.status,
            TurnStatus::Interrupted { .. } | TurnStatus::Unconfirmed { .. }
        ) {
            self.recovery_sequence = None;
        }
        self.sequence += 1;
        match event {
            ChatEvent::Activity { .. }
            | ChatEvent::Capabilities { .. }
            | ChatEvent::Context { .. }
            | ChatEvent::QueueChanged { .. }
            | ChatEvent::ProviderTurn { .. } => {}
            _ => self.append_to_assistant = matches!(event, ChatEvent::AssistantDelta { .. }),
        }
        Ok(())
    }
}
