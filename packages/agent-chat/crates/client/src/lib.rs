//! Shared state and background transport for native Agent Chat frontends.
mod attention;
pub use attention::{AttentionHost, AttentionSource, work_label};
mod connections;
mod first_prompt;
pub use first_prompt::{FirstDraft, FirstProject, FirstPrompt, StagedAttachment};
pub mod mailbox;
mod profile;
mod subscription;
mod transport;
pub use transport::pinned_tls;
mod upload;
pub use upload::read as read_first_attachment;
mod usage;
mod worker;

use agent_chat_protocol::{ChatState, ChatSummary, HistoryEntry, HostInfo, PromptPart};
pub use profile::{ClientProfile, HostIdentity, ReadingPosition, SavedWindow};
use std::sync::mpsc::Sender;
pub use worker::{Intent, Update, start, start_with_profile};

/// Filters applied by the selected host before paginating search results.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct HistoryQuery {
    pub query: String,
    pub archived: bool,
    pub pinned: Option<bool>,
    pub unread: Option<bool>,
    pub project_id: Option<String>,
    pub provider_id: Option<String>,
    pub status: Option<String>,
}

/// A client window's connection, selection and command state.
#[derive(Default)]
pub struct ClientState {
    pub usage: Option<agent_chat_protocol::ProviderUsage>,
    pub usage_loading: bool,
    pub usage_error: Option<String>,
    pub host: Option<HostInfo>,
    pub attention: Vec<AttentionHost>,
    pub hosts: Vec<String>,
    pub hosts_locked: bool,
    pub index: Option<usize>,
    pub local: bool,
    pub online: bool,
    pub busy: bool,
    pub chats: Vec<ChatSummary>,
    pub history: Vec<HistoryEntry>,
    pub history_more: bool,
    pub files: Vec<String>,
    pub file_query: String,
    pub sequence: u64,
    pub message_sequences: Vec<u64>,
    pub draft_parts: Vec<PromptPart>,
    pub selected: Option<ChatSummary>,
    pub selected_pinned: bool,
    pub selected_archived: bool,
    pub state: ChatState,
    pub notice: String,
    pub retry: bool,
    pub draft: String,
    pub host_identity: Option<HostIdentity>,
    pub restoring: bool,
    pub worker: Option<agent_chat_protocol::WorkerStatus>,
    pub worker_error: Option<String>,
    pub stored_draft: Option<agent_chat_protocol::Draft>,
    pub share: Option<(String, String, String)>,
}

impl ClientState {
    /// The user-visible host turn, if its worker can safely cancel it.
    pub fn stoppable_turn(&self) -> Option<&agent_chat_protocol::TurnId> {
        if matches!(
            self.state.status,
            agent_chat_protocol::TurnStatus::Running
                | agent_chat_protocol::TurnStatus::Waiting { .. }
        ) && self.worker.as_ref().is_some_and(|w| w.targeted_stop)
        {
            self.state.turn_id.as_ref()
        } else {
            None
        }
    }

    /// A host may be reachable through more than one paired address. Show its
    /// newest live observation once, ahead of any stale copy from another route.
    pub fn attention_hosts(&self) -> impl Iterator<Item = &AttentionHost> {
        self.attention
            .iter()
            .enumerate()
            .filter_map(move |(index, h)| {
                let winner = self
                    .attention
                    .iter()
                    .enumerate()
                    .filter(|(_, other)| {
                        other.source.identity.fingerprint() == h.source.identity.fingerprint()
                    })
                    .max_by_key(|(i, other)| {
                        (
                            other.status.is_none(),
                            other.last_seen,
                            std::cmp::Reverse(*i),
                        )
                    })
                    .map(|(i, _)| i);
                (winner == Some(index)).then_some(h)
            })
    }
    /// Last work overview received from this conversation's host.
    pub fn chat_attention(
        &self,
        id: &agent_chat_protocol::ChatId,
    ) -> Option<&agent_chat_protocol::ChatAttention> {
        self.attention
            .iter()
            .find(|h| Some(&h.source.identity) == self.host_identity.as_ref())
            .and_then(|h| h.entries.iter().find(|r| r.chat.id == *id))
    }
    /// Queue a user action. The worker serializes commands and retains IDs for retries.
    pub fn dispatch(&mut self, tx: &Sender<Intent>, intent: Intent) {
        if let Intent::RefreshUsage {
            host, provider_id, ..
        } = &intent
        {
            if !self.usage_matches(host, provider_id) || self.usage_loading {
                return;
            }
            self.usage_error = None;
            self.usage_loading = tx.send(intent).is_ok();
            if !self.usage_loading {
                self.usage_failed("The connection worker stopped. Reopen Agent Chat.".into());
            }
            return;
        }
        if intent.background() {
            if tx.send(intent).is_err() {
                self.notice = "The connection worker stopped. Reopen Agent Chat.".into();
            }
            return;
        }
        if self.busy {
            return;
        }
        self.retry = matches!(
            intent,
            Intent::Create(_)
                | Intent::StartChat(_)
                | Intent::Command(_, _)
                | Intent::Fork(..)
                | Intent::ForkAndSend(..)
                | Intent::Retry
        );
        self.notice.clear();
        self.busy = tx.send(intent).is_ok();
        if !self.busy {
            self.retry = false;
            self.notice = "The connection worker stopped. Reopen Agent Chat.".into();
        }
    }

    /// Apply one worker event in delivery order.
    pub fn apply(&mut self, event: Update) {
        match event {
            Update::FirstPromptAccepted { .. } | Update::FirstPromptRejected(_) => {
                self.retry = false;
            }
            Update::UsageInvalidated(_) => {}
            Update::Usage {
                host,
                provider_id,
                result,
            } => {
                if self.usage_matches(&host, &provider_id) {
                    self.usage_loading = false;
                    match result {
                        Ok(usage) if usage.provider_id == provider_id => {
                            self.usage = Some(usage);
                            self.usage_error = None;
                        }
                        Ok(_) => {
                            self.usage_failed("Received usage for a different provider.".into())
                        }
                        Err(error) => self.usage_failed(error),
                    }
                }
            }
            Update::AttentionSources(sources) => {
                self.attention = sources
                    .into_iter()
                    .map(|source| {
                        self.attention
                            .iter()
                            .find(|h| h.source == source)
                            .cloned()
                            .unwrap_or(AttentionHost {
                                source,
                                entries: Vec::new(),
                                last_seen: None,
                                status: Some("Checking host…".into()),
                            })
                    })
                    .collect();
            }
            Update::Attention {
                source,
                last_seen,
                result,
            } => {
                if let Some(host) = self.attention.iter_mut().find(|h| h.source == source) {
                    host.last_seen = last_seen;
                    match result {
                        Ok(entries) => {
                            host.entries = entries;
                            host.status = None;
                        }
                        Err(reason) => host.status = Some(reason),
                    }
                }
            }
            Update::RevealAttention(..)
            | Update::LinkedHosts(_)
            | Update::LinkInvitation(..)
            | Update::LinkAddress(_) => {}
            Update::Restoring(value) => self.restoring = value,
            Update::HostIdentity(key) => self.host_identity = Some(key),
            Update::Worker { chat, status } => {
                if self.selected.as_ref().is_some_and(|c| c.id == chat) {
                    self.worker = status;
                    self.worker_error = None;
                }
            }
            Update::WorkerError { chat, message } => {
                if self.selected.as_ref().is_some_and(|c| c.id == chat) {
                    self.worker = None;
                    self.worker_error = Some(message);
                }
            }
            Update::StoredDraft { chat, draft } => {
                if self.selected.as_ref().is_some_and(|c| c.id == chat) {
                    self.stored_draft = Some(draft);
                }
            }
            Update::Restore { chat, unsaved, .. } => {
                if self.selected.as_ref().is_some_and(|c| c.id == chat)
                    && let Some(draft) = unsaved
                {
                    self.draft = draft.text;
                    self.draft_parts = draft.parts;
                }
            }
            Update::Files { chat, query, paths } => {
                if self.selected.as_ref().is_some_and(|c| c.id == chat) {
                    self.files = paths;
                    self.file_query = query;
                }
            }
            Update::Preview { .. } => {}
            Update::Patched { chat, patch } => {
                if let Some(selected) = self.selected.as_mut().filter(|c| c.id == chat) {
                    if let Some(title) = patch.title {
                        selected.title = title;
                    }
                    if let Some(value) = patch.pinned {
                        self.selected_pinned = value;
                    }
                    if let Some(value) = patch.archived {
                        self.selected_archived = value;
                    }
                }
            }
            Update::Hosts(items) => self.hosts = items,
            Update::HostsLocked(locked) => self.hosts_locked = locked,
            Update::Connecting { index, local } => {
                self.clear_usage();
                self.host_identity = None;
                self.worker = None;
                self.stored_draft = None;
                self.worker_error = None;
                self.files.clear();
                self.file_query.clear();
                self.index = index;
                self.local = local;
                self.host = None;
                self.online = false;
                self.selected = None;
                self.chats.clear();
                self.history.clear();
                self.history_more = false;
                self.message_sequences.clear();
                self.sequence = 0;
                self.draft_parts.clear();
                self.draft.clear();
                self.state = ChatState::default();
                self.share = None;
                self.retry = false;
                self.notice.clear();
            }
            Update::Connected { index, local, host } => {
                self.index = Some(index);
                self.local = local;
                self.host = Some(host);
                self.online = true;
            }
            Update::Offline(message) => {
                if self.usage.is_some() || self.usage_loading {
                    self.usage_failed("The selected host is offline.".into());
                }
                self.online = false;
                self.notice = message;
            }
            Update::Chats(items) => self.chats = items,
            Update::History {
                entries: items,
                more,
            } => {
                self.history_more = more;
                if let Some(chat) = &mut self.selected
                    && let Some(entry) = items.iter().find(|e| e.chat.id == chat.id)
                {
                    chat.clone_from(&entry.chat);
                    self.selected_pinned = entry.pinned;
                    self.selected_archived = entry.archived;
                }
                self.history = items;
            }
            Update::Closed => {
                self.clear_usage();
                self.worker = None;
                self.stored_draft = None;
                self.worker_error = None;
                self.files.clear();
                self.file_query.clear();
                self.selected = None;
                self.state = ChatState::default();
                self.sequence = 0;
                self.message_sequences.clear();
                self.draft.clear();
                self.draft_parts.clear();
            }
            Update::Open(chat) => {
                if self
                    .selected
                    .as_ref()
                    .is_none_or(|previous| previous.provider_id != chat.provider_id)
                {
                    self.clear_usage();
                }
                self.worker = None;
                self.stored_draft = None;
                self.worker_error = None;
                let entry = self.history.iter().find(|e| e.chat.id == chat.id);
                self.selected_pinned = entry.is_some_and(|e| e.pinned);
                self.selected_archived = entry.is_some_and(|e| e.archived);
                self.files.clear();
                self.file_query.clear();
                self.sequence = 0;
                self.message_sequences.clear();
                self.draft_parts.clear();
                self.selected = Some(chat);
                self.state = ChatState::default();
                self.draft.clear();
                self.notice.clear();
                self.retry = false;
            }
            Update::Transcript(state) => {
                self.sequence = state.sequence;
                self.message_sequences.clone_from(&state.message_sequences);
                self.state = *state;
                self.online = true;
            }
            Update::Events { chat, records } => {
                if self.selected.as_ref().is_some_and(|c| c.id == chat) {
                    for record in records {
                        if record.sequence <= self.sequence {
                            continue;
                        }
                        if record.sequence != self.sequence + 1 {
                            self.notice =
                                "History is incomplete. Reopen the chat to reload it.".into();
                            return;
                        }
                        if let Err(e) = self.state.apply(&record.event) {
                            self.notice = e.to_string();
                            return;
                        }
                        self.sequence = record.sequence;
                    }
                    self.message_sequences.extend_from_slice(
                        &self.state.message_sequences[self.message_sequences.len()..],
                    );
                    self.online = true;
                }
            }
            Update::Draft { chat, draft } => {
                if self.selected.as_ref().is_some_and(|c| c.id == chat) {
                    self.stored_draft = Some(draft.clone());
                    self.draft = draft.text;
                    self.draft_parts = draft.parts;
                }
            }
            Update::Uploaded { chat, file } => {
                if self.selected.as_ref().is_some_and(|c| c.id == chat) {
                    self.draft_parts.push(PromptPart::Attachment { file });
                }
            }
            Update::SubmittedParts { chat, parts } => {
                if self.selected.as_ref().is_some_and(|c| c.id == chat) {
                    let submitted = parts
                        .iter()
                        .filter_map(|part| match part {
                            PromptPart::Text { text } => Some(text.as_str()),
                            _ => None,
                        })
                        .collect::<Vec<_>>()
                        .join("\n");
                    let files: Vec<_> = parts
                        .iter()
                        .filter(|p| !matches!(p, PromptPart::Text { .. }))
                        .collect();
                    if self.draft == submitted && self.draft_parts.iter().eq(files) {
                        self.draft.clear();
                        self.draft_parts.clear();
                    }
                }
                self.retry = false;
            }
            Update::Error(message) => self.notice = message,
            Update::CommandRejected(message) => {
                self.notice = message;
                self.retry = false;
            }
            Update::Accepted(submitted) => {
                if submitted.as_ref() == Some(&self.draft) {
                    self.draft.clear();
                }
                self.retry = false;
            }
            Update::Finished => self.busy = false,
            Update::Paired => self.share = None,
            Update::Sharing { addr, pin, code } => self.share = Some((addr, pin, code)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use agent_chat_protocol::{ChatEvent, ChatId, RecordedEvent, TurnStatus};
    fn selected() -> ChatSummary {
        ChatSummary {
            id: ChatId("here".into()),
            title: "Chat".into(),
            provider_id: "test".into(),
            project_id: "work".into(),
            status: TurnStatus::Idle,
        }
    }

    #[test]
    fn a_rejected_stop_preserves_the_draft_and_releases_retry() {
        let mut state = ClientState {
            busy: true,
            retry: true,
            draft: "an unsent follow-up".into(),
            ..Default::default()
        };
        state.apply(Update::CommandRejected(
            "This turn has already ended".into(),
        ));
        state.apply(Update::Finished);
        assert_eq!(state.draft, "an unsent follow-up");
        assert_eq!(state.notice, "This turn has already ended");
        assert!(!state.busy && !state.retry);
    }
    #[test]
    fn retired_observation_cannot_restore_forgotten_requests_or_shadow_a_live_route() {
        let mut state = ClientState::default();
        let local = AttentionSource {
            identity: HostIdentity::Local {
                certificate_sha256: "fixture".into(),
            },
            name: "Local".into(),
            generation: 1,
        };
        let other = AttentionSource {
            identity: HostIdentity::Paired {
                certificate_sha256: "fixture".into(),
                url: "https://paired.invalid".into(),
            },
            name: "Paired".into(),
            generation: 2,
        };
        state.apply(Update::AttentionSources(vec![local.clone(), other.clone()]));
        state.apply(Update::Attention {
            source: other.clone(),
            last_seen: Some(std::time::SystemTime::now()),
            result: Ok(vec![]),
        });
        assert_eq!(state.attention_hosts().count(), 1);
        assert!(state.attention_hosts().any(|s| s.source == other));
        let newer = AttentionSource {
            generation: 3,
            ..local.clone()
        };
        state.apply(Update::AttentionSources(vec![newer.clone()]));
        state.apply(Update::Attention {
            source: local,
            last_seen: None,
            result: Err("stale observer".into()),
        });
        assert_eq!(state.attention[0].source, newer);
        assert_eq!(state.attention[0].status.as_deref(), Some("Checking host…"));
    }
    #[test]
    fn cursor_stream_ignores_stale_chats_and_duplicate_events() {
        let chat = selected();
        let mut client = ClientState::default();
        client.apply(Update::Open(chat.clone()));
        let records = vec![RecordedEvent {
            sequence: 1,
            event: ChatEvent::AssistantDelta { text: "one".into() },
        }];
        client.apply(Update::Events {
            chat: ChatId("elsewhere".into()),
            records: records.clone(),
        });
        assert_eq!(client.sequence, 0);
        client.apply(Update::Events {
            chat: chat.id.clone(),
            records: records.clone(),
        });
        client.apply(Update::Events {
            chat: chat.id,
            records,
        });
        assert_eq!(client.state.messages[0].text, "one");
        assert_eq!(client.message_sequences, [1]);
    }
    #[test]
    fn receipt_for_an_older_prompt_preserves_new_attachments() {
        let chat = selected();
        let mut client = ClientState::default();
        client.apply(Update::Open(chat.clone()));
        client.draft = "explain".into();
        let text = PromptPart::Text {
            text: client.draft.clone(),
        };
        let resource = PromptPart::Resource {
            path: "src/lib.rs".into(),
        };
        client.draft_parts.push(resource.clone());
        client.apply(Update::SubmittedParts {
            chat: chat.id.clone(),
            parts: vec![text.clone()],
        });
        assert_eq!(client.draft, "explain");
        client.apply(Update::SubmittedParts {
            chat: chat.id,
            parts: vec![text, resource],
        });
        assert!(client.draft.is_empty() && client.draft_parts.is_empty());
    }
    #[test]
    fn receipt_preserves_edits_made_while_sending() {
        let mut client = ClientState {
            draft: "next prompt".into(),
            ..Default::default()
        };
        client.apply(Update::Accepted(Some("first prompt".into())));
        assert_eq!(client.draft, "next prompt");
        client.apply(Update::Accepted(Some("next prompt".into())));
        assert!(client.draft.is_empty());
    }

    #[test]
    fn switching_hosts_discards_host_specific_values() {
        let mut client = ClientState {
            draft: "private".into(),
            retry: true,
            online: true,
            share: Some(Default::default()),
            ..Default::default()
        };
        client.apply(Update::Connecting {
            index: Some(1),
            local: false,
        });
        assert_eq!(client.index, Some(1));
        assert!(
            client.draft.is_empty() && client.share.is_none() && !client.retry && !client.online
        );
    }
}
