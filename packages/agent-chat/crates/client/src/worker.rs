//! Network and credential work runs on a serial background thread. The UI receives
//! changes in order, so a slow response never lands in the wrong conversation.
use std::{
    sync::mpsc::{self, Receiver, Sender},
    time::{Duration, Instant},
};

use crate::{
    ClientProfile, FirstPrompt, HistoryQuery, HostIdentity, ReadingPosition, SavedWindow,
    connections::{self, Connection},
    subscription::Subscription,
    transport::{Address, Api, CommandFailure, Result},
};
use agent_chat_protocol::*;
use serde::Deserialize;

#[derive(Clone)]
/// A request from a native frontend to the serial connection worker.
pub enum Intent {
    RefreshUsage {
        host: HostIdentity,
        provider_id: String,
        force: bool,
    },
    OpenAttention(HostIdentity, ChatId, u64),
    ResolveRecovery(ChatId, u64),
    RefreshAttention,
    LinkedHosts,
    InviteHost,
    PrepareLink,
    LinkHost(LinkPeer),
    UnlinkHost(String),
    SelectHost(usize),
    UnlockHosts,
    Forget(usize),
    Pair {
        addr: String,
        pin: String,
        code: String,
    },
    Register(String),
    Share,
    Select(ChatId),
    Create(CreateChat),
    StartChat(FirstPrompt),
    Command(ChatId, ChatCommand),
    Search(HistoryQuery),
    MoreHistory,
    Files(ChatId, String),
    Patch(ChatId, ChatPatch),
    Delete(ChatId),
    Fork(ChatId, ForkChat),
    ForkAndSend(ChatId, ForkChat, Vec<PromptPart>),
    SaveDraft(ChatId, Draft),
    Upload(ChatId, std::path::PathBuf),
    UploadData(ChatId, String, Vec<u8>),
    Preview(ChatId, AttachmentRef),
    Read(ChatId, u64),
    Retry,
    Reconnect,
    UpgradeWorker(ChatId, UpgradeWorker),
    InspectWorker(ChatId),
}

impl Intent {
    pub(crate) fn background(&self) -> bool {
        matches!(
            self,
            Self::Search(_)
                | Self::RefreshUsage { .. }
                | Self::RefreshAttention
                | Self::InspectWorker(_)
                | Self::MoreHistory
                | Self::Files(..)
                | Self::SaveDraft(..)
                | Self::Read(..)
        )
    }
    fn supersedes(&self, previous: &Self) -> bool {
        match (self, previous) {
            (Self::Search(_), Self::Search(_) | Self::MoreHistory)
            | (Self::MoreHistory, Self::MoreHistory) => true,
            (Self::Files(a, _), Self::Files(b, _))
            | (Self::InspectWorker(a), Self::InspectWorker(b))
            | (Self::SaveDraft(a, _), Self::SaveDraft(b, _))
            | (Self::Read(a, _), Self::Read(b, _)) => a == b,
            _ => false,
        }
    }
}

/// An ordered change to the current host, conversation, or command.
pub enum Update {
    FirstPromptAccepted {
        submission_id: CommandId,
        chat: ChatId,
    },
    FirstPromptRejected(CommandId),
    UsageInvalidated(ChatId),
    Usage {
        host: HostIdentity,
        provider_id: String,
        result: Result<ProviderUsage>,
    },
    AttentionSources(Vec<crate::AttentionSource>),
    Attention {
        source: crate::AttentionSource,
        last_seen: Option<std::time::SystemTime>,
        result: Result<Vec<ChatAttention>>,
    },
    RevealAttention(ChatId, u64),
    LinkedHosts(Vec<LinkedHost>),
    LinkInvitation(LinkInvite, String),
    LinkAddress(String),
    Restoring(bool),
    HostIdentity(HostIdentity),
    Worker {
        chat: ChatId,
        status: Option<WorkerStatus>,
    },
    WorkerError {
        chat: ChatId,
        message: String,
    },
    Restore {
        chat: ChatId,
        reading: ReadingPosition,
        unsaved: Option<Draft>,
    },
    StoredDraft {
        chat: ChatId,
        draft: Draft,
    },
    Hosts(Vec<String>),
    HostsLocked(bool),
    Connecting {
        index: Option<usize>,
        local: bool,
    },
    Connected {
        index: usize,
        host: HostInfo,
        local: bool,
    },
    Offline(String),
    Chats(Vec<ChatSummary>),
    Open(ChatSummary),
    Transcript(Box<ChatState>),
    Closed,
    Patched {
        chat: ChatId,
        patch: ChatPatch,
    },
    Files {
        chat: ChatId,
        query: String,
        paths: Vec<String>,
    },
    Preview {
        chat: ChatId,
        file: AttachmentRef,
        bytes: Vec<u8>,
    },
    Events {
        chat: ChatId,
        records: Vec<RecordedEvent>,
    },
    History {
        entries: Vec<HistoryEntry>,
        more: bool,
    },
    Draft {
        chat: ChatId,
        draft: Draft,
    },
    Uploaded {
        chat: ChatId,
        file: AttachmentRef,
    },
    SubmittedParts {
        chat: ChatId,
        parts: Vec<PromptPart>,
    },
    Error(String),
    /// The host definitively declined the command. The draft remains editable.
    CommandRejected(String),
    Accepted(Option<String>),
    Finished,
    Paired,
    Sharing {
        addr: String,
        pin: String,
        code: String,
    },
}

#[derive(Deserialize)]
struct Sharing {
    port: u16,
    certificate_sha256: String,
    code: String,
}

fn reachable_address(port: u16) -> String {
    std::net::UdpSocket::bind("0.0.0.0:0")
        .and_then(|socket| {
            // Selecting a route does not transmit a datagram.
            socket.connect("192.0.2.1:9")?;
            socket.local_addr()
        })
        .map(|addr| format!("https://{}:{port}", addr.ip()))
        .unwrap_or_else(|_| format!("https://<desktop-address>:{port}"))
}

struct Session {
    api: Api,
    index: usize,
    selected: Option<(ChatId, Subscription)>,
    query: HistoryQuery,
    visible_pages: usize,
}

struct Worker {
    usage: crate::usage::Requests,
    attention: crate::attention::Observers,
    tx: Sender<Update>,
    hosts: Vec<Connection>,
    session: Option<Session>,
    retry: Option<Intent>,
    profile: ClientProfile,
    restore: Option<SavedWindow>,
    last_index: Option<usize>,
}

fn wait_for_capabilities(api: &Api, chat: &ChatId) -> Result<()> {
    let mut cursor = 0;
    let mut capabilities = SessionCapabilities::default();
    loop {
        let (events, _) = api.events_with_wait(&chat.0, cursor, 0, 0)?;
        let count = events.len();
        for record in events {
            cursor = record.sequence;
            if let ChatEvent::Capabilities {
                capabilities: snapshot,
            } = record.event
            {
                capabilities = snapshot;
            }
        }
        if count < EVENT_PAGE_SIZE {
            break;
        }
    }
    if capabilities != SessionCapabilities::default() {
        return Ok(());
    }
    api.change(reqwest::Method::POST, &["chats", &chat.0, "prepare"], &())?;
    let deadline = Instant::now() + Duration::from_secs(25);
    while Instant::now() < deadline {
        let (events, _) = api.events(&chat.0, cursor, 0)?;
        let mut preparation_error = None;
        for record in events {
            cursor = record.sequence;
            match record.event {
                ChatEvent::Capabilities { .. } => return Ok(()),
                ChatEvent::ControlFailed { reason } => preparation_error = Some(reason),
                _ => {}
            }
        }
        if let Some(reason) = preparation_error {
            return Err(reason);
        }
    }
    Err("The agent did not report attachment capabilities. Your message is still saved.".into())
}

#[cfg(test)]
#[path = "usage_tests.rs"]
mod usage_tests;

/// Start a connection worker. Drop the last intent sender to shut it down.
/// Consume updates in order and apply them on the frontend's UI thread.
pub fn start() -> (Sender<Intent>, Receiver<Update>) {
    match ClientProfile::production() {
        Ok(profile) => start_with_profile(profile),
        Err(error) => {
            let (tx, _) = mpsc::channel();
            let (events, updates) = mpsc::channel();
            let _ = events.send(Update::Error(error));
            (tx, updates)
        }
    }
}
pub fn start_with_profile(profile: ClientProfile) -> (Sender<Intent>, Receiver<Update>) {
    let (tx, rx) = mpsc::channel();
    let (events, updates) = mpsc::channel();
    std::thread::spawn(move || {
        let restore = match profile.saved_window() {
            Ok(window) => window,
            Err(error) => {
                let _ = events.send(Update::Error(error));
                None
            }
        };
        Worker {
            usage: Default::default(),
            attention: Default::default(),
            tx: events,
            hosts: vec![],
            session: None,
            retry: None,
            profile,
            restore,
            last_index: None,
        }
        .run(rx)
    });
    (tx, updates)
}

impl Worker {
    fn discard_restore(&mut self) {
        if self.restore.take().is_some() {
            self.tell(Update::Restoring(false));
        }
    }
    fn tell(&self, u: Update) {
        let _ = self.tx.send(u);
    }
    fn announce(&mut self) {
        self.attention.sync(&self.hosts, &self.tx);
        self.tell(Update::Hosts(
            self.hosts.iter().map(|c| c.name.clone()).collect(),
        ))
    }

    fn run(mut self, requests: Receiver<Intent>) {
        if self.restore.is_some() {
            self.tell(Update::Restoring(true));
        }
        match connections::local(&self.profile) {
            Ok(Some(c)) => self.hosts.push(c),
            Ok(None) => {}
            Err(e) => self.tell(Update::Error(e)),
        }
        match connections::startup_hosts(&self.profile) {
            Ok(Some(hosts)) => self.hosts.extend(hosts),
            Ok(None) => self.tell(Update::HostsLocked(true)),
            Err(e) => self.tell(Update::Error(e)),
        }
        self.announce();
        const INTERVAL: Duration = Duration::from_secs(5);
        let mut offline = false;
        let first = if let Some(saved) = &self.restore {
            let index = self.hosts.iter().position(|c| c.identity() == saved.host);
            if index.is_none() {
                self.tell(Update::Error("The saved host is unavailable. Unlock paired hosts or select a host to continue.".into()));
            }
            index
        } else {
            (!self.hosts.is_empty()).then_some(0)
        };
        if let Some(first) = first
            && let Err(error) = self.connect(first)
        {
            self.tell(Update::Offline(error));
            offline = true;
        }
        let mut delay = INTERVAL;
        let mut next_refresh = Instant::now() + delay;
        loop {
            // Background typing and read receipts must not starve a reconnect.
            let remaining = next_refresh.saturating_duration_since(Instant::now());
            if !remaining.is_zero() {
                match requests.recv_timeout(remaining) {
                    Ok(action) => {
                        self.handle_batch(action, &requests);
                        continue;
                    }
                    Err(mpsc::RecvTimeoutError::Disconnected) => return,
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                }
            }
            if self.session.is_some() || self.last_index.is_some() || self.restore.is_some() {
                let result = if offline || self.session.is_none() {
                    self.reconnect()
                } else {
                    self.describe()
                        .and_then(|()| self.restore_selection())
                        .and_then(|()| self.list())
                };
                if let Err(e) = result {
                    self.tell(Update::Offline(e));
                    offline = true;
                    delay = (delay.max(INTERVAL) * 2).min(Duration::from_secs(15));
                } else {
                    self.worker_status();
                    offline = false;
                    delay = INTERVAL;
                }
            }
            next_refresh = Instant::now() + delay;
        }
    }

    // Collapse interim autosaves, read positions and searches when the network
    // runs behind the editor. Never move work across a host change or command.
    fn handle_batch(&mut self, first: Intent, requests: &Receiver<Intent>) {
        let mut batch = vec![first];
        for _ in 0..64 {
            if !batch.last().is_some_and(Intent::background) {
                break;
            }
            let Ok(next) = requests.try_recv() else { break };
            batch.retain(|previous| !next.supersedes(previous));
            batch.push(next);
        }
        for action in batch {
            let background = action.background();
            if let Err(error) = self.handle(action) {
                self.tell(Update::Error(error));
            }
            if !background {
                self.tell(Update::Finished);
            }
        }
    }

    fn connect(&mut self, index: usize) -> Result<()> {
        self.usage.invalidate();
        let local = self.hosts.get(index).ok_or("Unknown host.")?.local;
        self.session = None;
        self.tell(Update::Connecting {
            index: Some(index),
            local,
        });
        self.retry = None;
        self.last_index = Some(index);
        let host = &mut self.hosts[index];
        host.revive_if_stopped(&self.profile)?;
        let identity = host.identity();
        let api = host.api()?;
        self.attention.sync(&self.hosts, &self.tx);
        self.tell(Update::HostIdentity(identity));
        self.session = Some(Session {
            api,
            index,
            selected: None,
            query: HistoryQuery::default(),
            visible_pages: 1,
        });
        self.describe()?;
        self.list()?;
        self.restore_selection()
    }
    fn restore_selection(&mut self) -> Result<()> {
        let Some(saved) = &self.restore else {
            return Ok(());
        };
        let Some(s) = &self.session else {
            return Ok(());
        };
        if self.hosts[s.index].identity() != saved.host {
            return Ok(());
        }
        let Some(id) = saved.chat.clone() else {
            self.discard_restore();
            return Ok(());
        };
        let chat: Option<ChatSummary> = s.api.get_optional(&["chats", &id.0])?;
        let Some(chat) = chat else {
            self.discard_restore();
            self.tell(Update::Error(
                "The previously selected conversation was deleted.".into(),
            ));
            return Ok(());
        };
        self.open_selected(chat, false)?;
        if let Some(saved) = self.restore.take() {
            self.tell(Update::Restore {
                chat: id,
                reading: saved.reading,
                unsaved: saved.unsaved,
            });
            self.tell(Update::Restoring(false));
        }
        Ok(())
    }
    fn worker_status(&self) {
        let Some(session) = &self.session else { return };
        let Some((chat, _)) = &session.selected else {
            return;
        };
        match session
            .api
            .get_optional::<WorkerStatus>(&["chats", &chat.0, "worker"])
        {
            Ok(Some(status)) if &status.chat_id != chat => self.tell(Update::WorkerError {
                chat: chat.clone(),
                message: "The host returned worker details for another conversation.".into(),
            }),
            Ok(status) => self.tell(Update::Worker {
                chat: chat.clone(),
                status,
            }),
            Err(message) => self.tell(Update::WorkerError {
                chat: chat.clone(),
                message,
            }),
        }
    }
    fn reconnect(&mut self) -> Result<()> {
        if self.session.is_none() {
            if let Some(index) = self.last_index {
                return self.connect(index);
            }
            if let Some(local) = connections::local(&self.profile)?
                && !self.hosts.iter().any(|h| h.local)
            {
                self.hosts.insert(0, local);
                self.announce();
            }
            if let Some(index) = self
                .restore
                .as_ref()
                .and_then(|s| self.hosts.iter().position(|c| c.identity() == s.host))
            {
                return self.connect(index);
            }
            return Ok(());
        }
        let session = self.session.as_mut().ok_or("Select a host first.")?;
        let previous = &mut self.hosts[session.index];
        if previous.local {
            let fresh =
                connections::local(&self.profile)?.ok_or("The local host has not started yet.")?;
            session.api = previous.refresh_local(fresh)?;
        }
        if let Some((chat, old)) = session.selected.take() {
            let cursor = old.cursor();
            drop(old);
            let reader =
                Subscription::start(session.api.clone(), chat.clone(), cursor, self.tx.clone());
            session.selected = Some((chat, reader));
        }
        self.attention.sync(&self.hosts, &self.tx);
        self.describe()?;
        self.list()?;
        self.restore_selection()
    }
    fn describe(&self) -> Result<()> {
        let s = self.session.as_ref().ok_or("Select a host first.")?;
        let host = s.api.get(&["hosts", "current"])?;
        self.tell(Update::Connected {
            index: s.index,
            host,
            local: self.hosts[s.index].local,
        });
        Ok(())
    }
    fn list(&mut self) -> Result<()> {
        self.history()
    }
    fn history(&self) -> Result<()> {
        let s = self.session.as_ref().ok_or("Select a host first.")?;
        let mut entries = Vec::new();
        let mut more = false;
        for _ in 0..s.visible_pages {
            let mut page = s.api.history(&s.query, entries.last())?;
            more = page.len() > 100;
            page.truncate(100);
            entries.extend(page);
            if !more {
                break;
            }
        }
        self.tell(Update::History { entries, more });
        Ok(())
    }
    fn open(&mut self, chat: ChatSummary) -> Result<()> {
        self.discard_restore();
        self.open_selected(chat, true)
    }
    fn open_selected(&mut self, chat: ChatSummary, prepare: bool) -> Result<()> {
        let s = self.session.as_mut().ok_or("Select a host first.")?;
        s.selected = None;
        let id = chat.id.clone();
        let draft = s.api.get(&["chats", &id.0, "draft"])?;
        let _ = self.tx.send(Update::Open(chat));
        let _ = self.tx.send(Update::Draft {
            chat: id.clone(),
            draft,
        });
        let reader = Subscription::start(s.api.clone(), id.clone(), 0, self.tx.clone());
        s.selected = Some((id.clone(), reader));
        if prepare {
            s.api
                .change(reqwest::Method::POST, &["chats", &id.0, "prepare"], &())?;
        }
        self.worker_status();
        Ok(())
    }
    fn api(&self) -> Result<&Api> {
        self.session
            .as_ref()
            .map(|s| &s.api)
            .ok_or_else(|| "Select a host first.".into())
    }
    fn upload(&self, chat: ChatId, name: String, bytes: Vec<u8>) -> Result<()> {
        let mime = crate::upload::mime(&bytes)?;
        let file = self.api()?.upload(&chat.0, &name, mime, bytes)?;
        self.tell(Update::Uploaded { chat, file });
        Ok(())
    }
    fn fork(
        &mut self,
        chat: ChatId,
        request: ForkChat,
        prompt: Option<Vec<PromptPart>>,
    ) -> Result<()> {
        self.retry = Some(match &prompt {
            Some(parts) => Intent::ForkAndSend(chat.clone(), request.clone(), parts.clone()),
            None => Intent::Fork(chat.clone(), request.clone()),
        });
        let child: ChatSummary = self.api()?.post(&["chats", &chat.0, "fork"], &request)?;
        let child_id = child.id.clone();
        self.list()?;
        self.open(child)?;
        if let Some(parts) = prompt {
            let command = ChatCommand {
                id: CommandId(format!("{}-submit", request.command_id)),
                action: Action::Submit { parts },
            };
            self.handle(Intent::Command(child_id, command))
        } else {
            self.retry = None;
            Ok(())
        }
    }

    fn start_chat(&mut self, prompt: FirstPrompt) -> Result<()> {
        let session = self.session.as_ref().ok_or("Select a host first.")?;
        if self.hosts[session.index].identity() != prompt.host {
            return Err(
                "Reconnect to the original host before retrying your first message.".into(),
            );
        }
        if prompt.text.trim().is_empty() && prompt.files.is_empty() {
            return Err("Write a message or attach a file first.".into());
        }
        let allowed_files = 64 - usize::from(!prompt.text.trim().is_empty());
        let invalid_draft = if prompt.files.len() > allowed_files {
            Some("The first message has too many attachments.".to_owned())
        } else if prompt.text.len() > 256 * 1024 {
            Some("The first message is too long.".to_owned())
        } else {
            prompt
                .files
                .iter()
                .find(|file| !file.path.is_file())
                .map(|file| format!("Cannot open {}. Add the attachment again.", file.name))
        };
        if let Some(error) = invalid_draft {
            if !self
                .profile
                .first_prompt()?
                .is_some_and(|pending| pending == prompt)
            {
                self.tell(Update::FirstPromptRejected(prompt.submission_id));
            }
            return Err(error);
        }
        let api = session.api.clone();
        let (was_pending, _attempt) = match self.profile.begin_first_prompt(&prompt) {
            Ok(Some(attempt)) => attempt,
            Ok(None) => return Err("Another window is sending this first message.".into()),
            Err(error) => {
                self.tell(Update::FirstPromptRejected(prompt.submission_id));
                return Err(error);
            }
        };
        self.retry = Some(Intent::StartChat(prompt.clone()));
        let chat = if let Some(project) = prompt.project {
            api.confirmed_post(
                &["chats"],
                &CreateChat {
                    command_id: prompt.creation_id,
                    project_id: project.id,
                    provider_id: prompt.provider_id,
                    title: prompt.title,
                    workspace: project.mode,
                    model: prompt.model,
                    mode: prompt.mode,
                },
            )
        } else {
            api.confirmed_post(
                &["scratch-chats"],
                &CreateScratch {
                    command_id: prompt.creation_id,
                    provider_id: prompt.provider_id,
                    title: prompt.title,
                },
            )
        };
        let chat: ChatSummary =
            self.first_prompt_result(&prompt.submission_id, was_pending, chat)?;
        let mut parts = Vec::new();
        if !prompt.text.trim().is_empty() {
            parts.push(PromptPart::Text { text: prompt.text });
        }
        if !prompt.files.is_empty() {
            wait_for_capabilities(&api, &chat.id)?;
        }
        for staged in prompt.files {
            let (_, bytes) = crate::upload::read(&staged.path)?;
            let mime = crate::upload::mime(&bytes)?;
            let file = api.upload(&chat.id.0, &staged.name, mime, bytes)?;
            parts.push(PromptPart::Attachment { file });
        }
        let command = ChatCommand {
            id: prompt.submission_id.clone(),
            action: Action::Submit { parts },
        };
        self.first_prompt_result(
            &prompt.submission_id,
            was_pending,
            api.command(&chat.id, &command),
        )?;
        self.retry = None;
        self.tell(Update::FirstPromptAccepted {
            submission_id: prompt.submission_id,
            chat: chat.id.clone(),
        });
        self.open(chat)?;
        self.list()
    }

    fn first_prompt_result<T>(
        &mut self,
        id: &CommandId,
        was_pending: bool,
        result: std::result::Result<T, CommandFailure>,
    ) -> Result<T> {
        match result {
            Ok(receipt) => Ok(receipt),
            Err(CommandFailure::Rejected(error)) if !was_pending => {
                self.profile.reject_first_prompt(id)?;
                self.retry = None;
                self.tell(Update::FirstPromptRejected(id.clone()));
                Err(error)
            }
            Err(CommandFailure::Rejected(error) | CommandFailure::Unconfirmed(error)) => Err(error),
        }
    }

    fn handle(&mut self, action: Intent) -> Result<()> {
        match action {
            Intent::RefreshUsage {
                host,
                provider_id,
                force,
            } => {
                if let Some(session) = &self.session
                    && self.hosts[session.index].identity() == host
                {
                    self.usage.refresh(
                        session.api.clone(),
                        host,
                        provider_id,
                        force,
                        self.tx.clone(),
                    );
                }
                Ok(())
            }
            Intent::RefreshAttention => {
                self.attention.refresh();
                Ok(())
            }
            Intent::OpenAttention(host, chat, seq) => {
                let index = self
                    .hosts
                    .iter()
                    .position(|h| h.identity() == host)
                    .ok_or("This host is no longer connected.")?;
                self.discard_restore();
                if self.session.as_ref().is_none_or(|s| s.index != index) {
                    self.connect(index)?;
                }
                let active: Vec<ChatAttention> = self.api()?.get(&["attention"])?;
                self.attention.refresh();
                let row = active
                    .into_iter()
                    .find(|r| r.chat.id == chat && r.sequence == seq && r.needs_you())
                    .ok_or("This request has already been resolved or replaced.")?;
                self.open_selected(row.chat, false)?;
                self.tell(Update::RevealAttention(chat, seq));
                Ok(())
            }
            Intent::ResolveRecovery(chat, sequence) => {
                self.api()?.change(
                    reqwest::Method::POST,
                    &["chats", &chat.0, "recovery"],
                    &serde_json::json!({"sequence":sequence}),
                )?;
                self.attention.refresh();
                Ok(())
            }
            Intent::LinkedHosts => {
                self.tell(Update::LinkedHosts(
                    self.api()?.get(&["messaging", "peers"])?,
                ));
                Ok(())
            }
            Intent::InviteHost => {
                let invite: LinkInvite = self
                    .api()?
                    .post(&["messaging", "invites"], &serde_json::json!({}))?;
                let address = reachable_address(invite.port);
                self.tell(Update::LinkInvitation(invite, address));
                Ok(())
            }
            Intent::PrepareLink => {
                #[derive(Deserialize)]
                struct Listener {
                    port: u16,
                }
                let listener: Listener = self
                    .api()?
                    .post(&["messaging", "listen"], &serde_json::json!({}))?;
                self.tell(Update::LinkAddress(reachable_address(listener.port)));
                Ok(())
            }
            Intent::LinkHost(request) => {
                let _: LinkedHost = self.api()?.post(&["messaging", "peers"], &request)?;
                self.handle(Intent::LinkedHosts)
            }
            Intent::UnlinkHost(id) => {
                self.api()?
                    .change(reqwest::Method::DELETE, &["messaging", "peers", &id], &())?;
                self.handle(Intent::LinkedHosts)
            }
            Intent::Files(chat, query) => {
                let paths = self.api()?.files(&chat.0, &query)?;
                self.tell(Update::Files { chat, query, paths });
                Ok(())
            }
            Intent::Search(query) => {
                let s = self.session.as_mut().ok_or("Select a host first.")?;
                s.query = query;
                s.visible_pages = 1;
                self.history()
            }
            Intent::MoreHistory => {
                let s = self.session.as_mut().ok_or("Select a host first.")?;
                s.visible_pages = s.visible_pages.saturating_add(1);
                self.history()
            }
            Intent::Patch(chat, patch) => {
                self.api()?
                    .change(reqwest::Method::PATCH, &["chats", &chat.0], &patch)?;
                self.tell(Update::Patched { chat, patch });
                self.list()
            }
            Intent::Delete(chat) => {
                self.api()?
                    .change(reqwest::Method::DELETE, &["chats", &chat.0], &())?;
                if let Some(s) = self.session.as_mut()
                    && s.selected.as_ref().is_some_and(|(id, _)| *id == chat)
                {
                    s.selected = None;
                    self.tell(Update::Closed);
                }
                self.list()
            }
            Intent::Fork(chat, request) => self.fork(chat, request, None),
            Intent::ForkAndSend(chat, request, parts) => self.fork(chat, request, Some(parts)),
            Intent::SaveDraft(chat, draft) => {
                self.api()?
                    .change(reqwest::Method::PUT, &["chats", &chat.0, "draft"], &draft)?;
                self.tell(Update::StoredDraft { chat, draft });
                Ok(())
            }
            Intent::Read(chat, sequence) => self.api()?.change(
                reqwest::Method::PUT,
                &["chats", &chat.0, "read"],
                &serde_json::json!({"sequence":sequence}),
            ),
            Intent::Upload(chat, path) => {
                let (name, bytes) = crate::upload::read(&path)?;
                self.upload(chat, name, bytes)
            }
            Intent::UploadData(chat, name, bytes) => self.upload(chat, name, bytes),
            Intent::Preview(chat, file) => {
                let bytes = self.api()?.download(&chat.0, &file)?;
                self.tell(Update::Preview { chat, file, bytes });
                Ok(())
            }
            Intent::InspectWorker(id) => {
                if self
                    .session
                    .as_ref()
                    .is_some_and(|s| s.selected.as_ref().is_some_and(|(chat, _)| *chat == id))
                {
                    self.worker_status();
                }
                Ok(())
            }
            Intent::SelectHost(i) => {
                if self
                    .restore
                    .as_ref()
                    .is_some_and(|s| self.hosts.get(i).is_some_and(|h| h.identity() != s.host))
                {
                    self.discard_restore();
                }
                self.connect(i)
            }
            Intent::UpgradeWorker(chat, request) => {
                if !self
                    .session
                    .as_ref()
                    .is_some_and(|s| s.selected.as_ref().is_some_and(|(id, _)| id == &chat))
                {
                    return Err("Select this conversation before upgrading its worker.".into());
                }
                self.retry = None;
                let result = self
                    .api()?
                    .post::<WorkerStatus>(&["chats", &chat.0, "worker", "upgrade"], &request);
                match result {
                    Ok(status) if status.chat_id == chat => {
                        self.tell(Update::Worker {
                            chat,
                            status: Some(status),
                        });
                        Ok(())
                    }
                    Ok(_) => {
                        Err("The host returned worker details for another conversation.".into())
                    }
                    Err(error) => {
                        self.worker_status();
                        Err(error)
                    }
                }
            }
            Intent::UnlockHosts => {
                let paired = connections::paired(&self.profile)?;
                let previous = self
                    .session
                    .as_ref()
                    .and_then(|s| self.hosts.get(s.index))
                    .map(|h| h.address.clone());
                // Reading inside this serial intent orders it with Forget.
                self.hosts.retain(|host| host.local);
                self.hosts.extend(paired);
                self.tell(Update::HostsLocked(false));
                self.announce();
                if !self.hosts.is_empty() {
                    let next = if let Some(saved) = &self.restore {
                        self.hosts
                            .iter()
                            .position(|h| h.identity() == saved.host)
                            .ok_or("The saved host is unavailable. Select a host to continue.")?
                    } else {
                        previous
                            .and_then(|a| self.hosts.iter().position(|h| h.address == a))
                            .unwrap_or(0)
                    };
                    self.connect(next)?;
                }
                Ok(())
            }
            Intent::Forget(index) => {
                let host = self.hosts.get(index).ok_or("Unknown host.")?;
                connections::forget(&self.profile, host)?;
                let cleared = self.profile.forget_window(&host.identity());
                self.discard_restore();
                self.last_index = None;
                self.hosts.remove(index);
                self.session = None;
                self.retry = None;
                self.tell(Update::Connecting {
                    index: None,
                    local: false,
                });
                self.announce();
                cleared
            }
            Intent::Reconnect => self.reconnect(),
            Intent::Pair { addr, pin, code } => {
                let address = Address::new(&addr, &pin)?;
                let mut api = Api::new(&address, String::new())?;
                let reply: PairResponse = api.post(
                    &["pair"],
                    &PairRequest {
                        code: code.trim().to_owned(),
                        device_name: format!("Agent Chat ({})", std::env::consts::OS),
                    },
                )?;
                api.authenticate(reply.token.clone());
                let host: HostInfo = api.get(&["hosts", "current"])?;
                let c = Connection::paired(host.name, address, reply.token);
                connections::save(&self.profile, &c)?;
                self.discard_restore();
                self.hosts
                    .retain(|old| old.local || old.address.url != c.address.url);
                self.hosts.push(c);
                self.announce();
                self.tell(Update::Paired);
                self.connect(self.hosts.len() - 1)
            }
            Intent::Register(path) => {
                let connected = connections::start_host(&self.profile, Some(&path))?;
                let _: ProjectInfo = connected
                    .api()?
                    .post(&["projects"], &serde_json::json!({"path":path}))?;
                self.discard_restore();
                let index = if let Some(i) = self.hosts.iter().position(|c| c.local) {
                    self.hosts[i] = connected;
                    i
                } else {
                    self.hosts.insert(0, connected);
                    0
                };
                self.announce();
                self.connect(index)
            }
            Intent::Share => {
                let s = self
                    .session
                    .as_ref()
                    .ok_or("Select the local host first.")?;
                if !self.hosts[s.index].local {
                    return Err("Open this computer's host to pair a device.".into());
                }
                let share: Sharing = s.api.post(&["sharing"], &serde_json::json!({}))?;
                let address = reachable_address(share.port);
                self.tell(Update::Sharing {
                    addr: address,
                    pin: share.certificate_sha256,
                    code: share.code,
                });
                Ok(())
            }
            Intent::Select(id) => {
                let chat = self.api()?.get(&["chats", &id.0])?;
                self.open(chat)
            }
            Intent::Retry => {
                let previous = self
                    .retry
                    .clone()
                    .ok_or("No unacknowledged action to retry.")?;
                self.handle(previous)
            }
            Intent::StartChat(prompt) => self.start_chat(prompt),
            Intent::Create(request) => {
                let s = self.session.as_ref().ok_or("Select a host first.")?;
                self.retry = Some(Intent::Create(request.clone()));
                let chat: ChatSummary = s.api.post(&["chats"], &request)?;
                self.list()?;
                self.open(chat)?;
                // If the refresh fails after the host commits, repeat the same
                // creation ID to recover the original chat and its transcript.
                self.retry = None;
                Ok(())
            }
            Intent::Command(chat, cmd) => {
                let s = self.session.as_ref().ok_or("Select a host first.")?;
                self.retry = Some(Intent::Command(chat.clone(), cmd.clone()));
                match s.api.command(&chat, &cmd) {
                    Ok(_) => {}
                    Err(CommandFailure::Rejected(message)) => {
                        self.retry = None;
                        self.tell(Update::CommandRejected(message));
                        return Ok(());
                    }
                    Err(CommandFailure::Unconfirmed(message)) => return Err(message),
                }
                self.attention.refresh();
                self.retry = None;
                match cmd.action {
                    Action::Send { text } => self.tell(Update::Accepted(Some(text))),
                    Action::Submit { parts }
                    | Action::Steer { parts, .. }
                    | Action::Enqueue { parts } => {
                        self.tell(Update::SubmittedParts { chat, parts })
                    }
                    _ => self.tell(Update::Accepted(None)),
                }
                Ok(())
            }
        }
    }
}
