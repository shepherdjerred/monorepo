//! Stock Windows desktop frontend. Network and provider work stays in the shared client.
mod actions;
pub(super) mod clipboard;
mod conversation;
pub(super) mod dialog;
mod layout;
mod links;
mod management;
pub(super) mod native;
#[path = "../src/macos/chat/patches.rs"]
mod patches;
mod placement;
mod reading;
use agent_chat_client::{
    ClientProfile, ClientState, HistoryQuery, HostIdentity, Intent, ReadingPosition, SavedWindow,
    Update,
};
use agent_chat_protocol::*;
use native::{Event, Window};
use std::{
    collections::{BTreeMap, VecDeque},
    path::PathBuf,
    process::ExitCode,
    sync::mpsc::{self, Sender},
};
use windows_sys::Win32::UI::WindowsAndMessaging::*;
mod id {
    pub(super) const NEW: u16 = 101;
    pub(super) const INBOX: u16 = 102;
    pub(super) const HOST: u16 = 103;
    pub(super) const SEARCH: u16 = 104;
    pub(super) const LIST: u16 = 105;
    pub(super) const TRANSCRIPT: u16 = 110;
    pub(super) const COMPOSE: u16 = 111;
    pub(super) const SEND: u16 = 112;
    pub(super) const STOP: u16 = 113;
    pub(super) const INSPECT: u16 = 114;
    pub(super) const REQUEST: u16 = 115;
    pub(super) const CHOICES: u16 = 116;
    pub(super) const RESPOND: u16 = 117;
    pub(super) const REPLY: u16 = 118;
    pub(super) const REPLY_SEND: u16 = 119;
    pub(super) const TITLE: u16 = 120;
    pub(super) const STATUS: u16 = 121;
    pub(super) const TOOLS: u16 = 122;
    pub(super) const ATTACHMENTS: u16 = 123;
    pub(super) const SETTINGS: u16 = 124;
    pub(super) const FILTER: u16 = 125;
    pub(super) const MORE: u16 = 126;
    pub(super) const OPEN_ROW: u16 = 127;
    pub(super) const PROJECT: u16 = 128;
    pub(super) const HOSTS: u16 = 129;
    pub(super) const RETRY: u16 = 130;
    pub(super) const NOTICE: u16 = 131;
    pub(super) const FIND: u16 = 132;
    pub(super) const FOCUS_SEARCH: u16 = 133;
    pub(super) const APPLY_SEARCH: u16 = 134;
    pub(super) const SECTION: u16 = 135;
    pub(super) const ITEMS: u16 = 136;
    pub(super) const DETAIL: u16 = 137;
    pub(super) const TASK: u16 = 138;
    pub(super) const FILES: u16 = 139;
    pub(super) const JUMP: u16 = 140;
    pub(super) const RECOVER: u16 = 141;
    pub(super) const STEER: u16 = 142;
    pub(super) const ATTACH: u16 = 143;
    pub(super) const WELCOME: u16 = 144;
    pub(super) const CONNECT: u16 = 145;
    pub(super) const INBOX_LIST: u16 = 146;
    pub(super) const INBOX_OPEN: u16 = 147;
    pub(super) const INBOX_DETAIL: u16 = 148;
    pub(super) const HOST_LABEL: u16 = 149;
    pub(super) const INPUT_LABEL: u16 = 150;
    pub(super) const INSPECT_LABEL: u16 = 151;
    pub(super) const WORKER: u16 = 152;
    pub(super) const UPGRADE: u16 = 153;
    pub(super) const SUGGEST: u16 = 154;
    pub(super) const CLOSE: u16 = 155;
    pub(super) const DISCLOSE: u16 = 156;
    pub(super) const PICK_FILE: u16 = 157;
    pub(super) const PREVIEW_DRAFT: u16 = 158;
    pub(super) const BUILDS: u16 = 159;
}
#[derive(Clone, PartialEq, Eq)]
struct HistoryRow {
    chat: ChatSummary,
    seq: u64,
    label: String,
}
#[derive(Clone, PartialEq, Eq)]
struct InboxRow {
    host: HostIdentity,
    chat: ChatId,
    seq: u64,
    online: bool,
    label: String,
    detail: String,
}
struct App {
    w: Window,
    state: ClientState,
    tx: Sender<Intent>,
    profile: ClientProfile,
    inbox: bool,
    inspector: bool,
    section: usize,
    inspected: Option<String>,
    file_index: usize,
    inbox_rows: Vec<InboxRow>,
    history: Vec<HistoryRow>,
    hosts: Vec<String>,
    decision: Option<PendingDecision>,
    draft_edited: bool,
    history_query: HistoryQuery,
    transcript: reading::Transcript,
    pending_read: Option<(ChatId, ReadingPosition)>,
    range_query: String,
    cached: BTreeMap<u16, Vec<String>>,
    read: Option<(ChatId, u64)>,
    preview: Option<tempfile::TempDir>,
    suggestions: Vec<String>,
    pending_form: Option<Update>,
    pending_uploads: VecDeque<PathBuf>,
}
pub(super) fn run(args: impl Iterator<Item = std::ffi::OsString>) -> ExitCode {
    match parse_profile(args).and_then(start) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            native::alert(std::ptr::null_mut(), "Agent Chat", &e, MB_OK | MB_ICONERROR);
            ExitCode::FAILURE
        }
    }
}
pub(super) fn parse_profile(
    mut args: impl Iterator<Item = std::ffi::OsString>,
) -> Result<ClientProfile, String> {
    match args.next() {
        None => ClientProfile::production(),
        Some(arg) if arg == "--profile-root" => {
            let dir = args.next().ok_or("Missing --profile-root directory.")?;
            if args.next().is_some() {
                return Err("Unexpected Agent Chat argument.".into());
            }
            ClientProfile::isolated(&PathBuf::from(dir))
        }
        _ => Err("Usage: AgentChat.exe [--profile-root DIRECTORY]".into()),
    }
}
fn start(profile: ClientProfile) -> Result<(), String> {
    let _com = dialog::Apartment::open()?;
    let mut window = Window::new()?;
    layout::controls(&mut window)?;
    let (tx, updates) = agent_chat_client::start_with_profile(profile.clone());
    let (relay, rx) = mpsc::channel();
    let target = window.hwnd as usize;
    std::thread::spawn(move || {
        for update in updates {
            if relay.send(update).is_err() {
                break;
            }
            native::wake(target);
        }
    });
    let mut app = App {
        w: window,
        state: Default::default(),
        tx,
        profile,
        inbox: false,
        inspector: false,
        section: 0,
        inspected: None,
        file_index: 0,
        inbox_rows: vec![],
        history: vec![],
        hosts: vec![],
        decision: None,
        draft_edited: false,
        history_query: Default::default(),
        transcript: Default::default(),
        pending_read: None,
        range_query: String::new(),
        cached: Default::default(),
        read: None,
        preview: None,
        suggestions: vec![],
        pending_form: None,
        pending_uploads: VecDeque::new(),
    };
    app.render();
    if let Err(error) = placement::restore(app.w.hwnd, &app.profile.window_placement_path()) {
        app.w.showing();
        app.state.notice = format!("Could not restore window placement: {error}");
        app.render();
    }
    app.w.focus(id::NEW);
    loop {
        while let Some(event) = native::next() {
            match event {
                Event::Wake => {
                    for update in rx.try_iter() {
                        app.apply(update);
                    }
                    app.render();
                }
                Event::Command(id, code) => {
                    if let Err(e) = app.command(id, code) {
                        app.state.notice = e;
                    }
                    app.render();
                }
                Event::Layout => app.layout(),
                Event::Dpi => {
                    app.w.new_fonts();
                    app.layout();
                }
                Event::OpenLink(link) => {
                    if let Err(error) = link.open(app.w.hwnd) {
                        app.state.notice = error;
                        app.render();
                    }
                }
                Event::Close => match app.checkpoint().and_then(|()| {
                    placement::save(app.w.hwnd, &app.profile.window_placement_path())
                }) {
                    Ok(()) => {
                        app.w.shutdown();
                        return Ok(());
                    }
                    Err(e) => {
                        native::alert(app.w.hwnd, "Save session", &e, MB_ICONERROR);
                    }
                },
                Event::Drop(paths) => {
                    if app.chat().is_some() {
                        app.pending_uploads.extend(paths);
                        app.next_upload();
                    }
                    app.render();
                }
                Event::PasteImage(image) => {
                    match (app.chat(), image) {
                        (Some(chat), Ok(bytes)) => {
                            app.dispatch(Intent::UploadData(chat, "clipboard.png".into(), bytes))
                        }
                        (_, Err(e)) => app.state.notice = e,
                        _ => {}
                    }
                    app.render();
                }
            }
        }
        if !native::pump(&app.w)? {
            return Ok(());
        }
    }
}
impl App {
    fn dispatch(&mut self, i: Intent) {
        self.state.dispatch(&self.tx, i);
    }
    fn chat(&self) -> Option<ChatId> {
        self.state.selected.as_ref().map(|c| c.id.clone())
    }
    fn act(&mut self, action: Action) {
        if let Some(chat) = self.chat() {
            self.dispatch(Intent::Command(
                chat,
                ChatCommand {
                    id: CommandId::new(),
                    action,
                },
            ));
        }
    }
    fn apply(&mut self, mut update: Update) {
        if self.draft_edited
            && let Update::Restore { unsaved, .. } = &mut update
        {
            *unsaved = None;
        }
        match &update {
            Update::LinkedHosts(_) | Update::LinkInvitation(..) | Update::LinkAddress(_) => {
                // The worker emits Finished after each foreground response. Present the next
                // native form after that boundary so its action can start a new request.
                self.pending_form = Some(update);
                return;
            }
            Update::Sharing { addr, pin, code } => {
                self.display("Pair a Device",&format!("Host address\r\n{addr}\r\n\r\nCertificate fingerprint\r\n{pin}\r\n\r\nOne-time code\r\n{code}"));
            }
            Update::Preview { chat, file, bytes } if self.chat().as_ref() == Some(chat) => {
                if let Err(e) = self.preview(file, bytes) {
                    self.state.notice = e;
                }
                return;
            }
            Update::RevealAttention(chat, seq) => {
                self.inbox = false;
                self.pending_read = Some((chat.clone(), reading::at_event(*seq)));
            }
            Update::Restore {
                chat,
                reading,
                unsaved,
            } if self.chat().as_ref() == Some(chat) => {
                self.pending_read = Some((chat.clone(), reading.clone()));
                if let Some(d) = unsaved
                    && !self.draft_edited
                {
                    self.w.set(id::COMPOSE, &d.text);
                    self.draft_edited = true;
                }
            }
            Update::Open(_) | Update::Closed | Update::Connecting { .. } => {
                self.draft_edited = false;
                self.w.set(id::COMPOSE, "");
                self.transcript.clear(&self.w);
                self.decision = None;
                self.inspected = None;
                self.file_index = 0;
                self.read = None;
                if !matches!(&update, Update::Open(c) if self.pending_read.as_ref().is_some_and(|(id,_)|*id==c.id))
                {
                    self.pending_read = None;
                }
                self.cached.clear();
                self.suggestions.clear();
                self.pending_uploads.clear();
            }
            Update::Draft { chat, draft } if self.chat().as_ref() == Some(chat) => {
                if self.draft_edited {
                    return;
                }
                self.w.set(id::COMPOSE, &draft.text);
            }
            _ => {}
        }
        let uploaded =
            matches!(update,Update::Uploaded{ref chat,..} if self.chat().as_ref()==Some(chat));
        let accepted = matches!(&update,Update::SubmittedParts{chat,..} if self.chat().as_ref()==Some(chat))
            || matches!(&update, Update::Accepted(Some(_)));
        let had_draft = !self.state.draft.is_empty() || !self.state.draft_parts.is_empty();
        let finished = matches!(update, Update::Finished);
        self.state.apply(update);
        if finished && let Some(form) = self.pending_form.take() {
            match form {
                Update::LinkedHosts(peers) => self.links(&peers),
                Update::LinkInvitation(invite, url) => self.invite(&invite, &url),
                Update::LinkAddress(url) => self.accept_invite(&url),
                _ => {}
            }
        }
        if finished {
            self.next_upload();
        }
        if accepted && self.state.draft.is_empty() && self.state.draft_parts.is_empty() {
            self.w.set(id::COMPOSE, "");
            self.draft_edited = false;
            if had_draft && let Some(chat) = self.chat() {
                self.dispatch(Intent::SaveDraft(chat, Draft::default()));
            }
        }
        if uploaded {
            self.save_draft();
        }
    }
    fn next_upload(&mut self) {
        if !self.state.busy
            && self.state.online
            && let Some(p) = self.pending_uploads.pop_front()
        {
            self.upload(p);
        }
    }
    fn checkpoint(&self) -> Result<(), String> {
        if self.state.restoring {
            return Ok(());
        }
        let Some(host) = self.state.host_identity.clone() else {
            return Ok(());
        };
        let draft = Draft {
            text: self.w.text(id::COMPOSE),
            parts: self.state.draft_parts.clone(),
        };
        let unsaved = (self.draft_edited && self.state.stored_draft.as_ref() != Some(&draft))
            .then_some(draft);
        self.profile.save_window(&SavedWindow {
            host,
            chat: self.chat(),
            reading: self.transcript.reading(&self.w),
            unsaved,
        })
    }
    fn save_draft(&mut self) {
        if let Some(chat) = self.chat() {
            let draft = Draft {
                text: self.w.text(id::COMPOSE),
                parts: self.state.draft_parts.clone(),
            };
            self.state.draft.clone_from(&draft.text);
            self.draft_edited = true;
            self.dispatch(Intent::SaveDraft(chat, draft));
        }
    }
    fn select_items(&mut self, id: u16, list: bool, items: Vec<String>, selected: Option<usize>) {
        if self.cached.get(&id) != Some(&items) {
            self.w.choices(id, list, &items, selected);
            self.cached.insert(id, items);
        }
    }
    fn render(&mut self) {
        if self.hosts != self.state.hosts {
            self.hosts.clone_from(&self.state.hosts);
            self.w
                .choices(id::HOST, false, &self.hosts, self.state.index);
        }
        if let Some(i) = self.state.index {
            self.w.send(id::HOST, CB_SETCURSEL, i, 0);
        }
        self.render_history();
        self.render_inbox();
        self.w.enable(
            id::NEW,
            self.state.host.is_some() && self.state.online && !self.state.busy,
        );
        let selected = self.chat();
        let name = if self.inbox {
            "Needs You"
        } else {
            self.state
                .selected
                .as_ref()
                .map_or("Agent Chat", |c| &c.title)
        };
        self.w.set(id::TITLE, name);
        native::set(
            self.w.hwnd,
            &if selected.is_some() || self.inbox {
                format!("{name} — Agent Chat")
            } else {
                "Agent Chat".into()
            },
        );
        let host = self.state.host.as_ref();
        let subtitle = if self.inbox {
            let n = self.inbox_rows.iter().filter(|r| r.online).count();
            format!("{n} open request{}", if n == 1 { "" } else { "s" })
        } else if let Some(chat) = &self.state.selected {
            let project = host
                .and_then(|h| h.projects.iter().find(|p| p.id == chat.project_id))
                .map_or(chat.project_id.as_str(), |p| p.name.as_str());
            let agent = host
                .and_then(|h| h.providers.iter().find(|p| p.id == chat.provider_id))
                .map_or(chat.provider_id.as_str(), |p| p.name.as_str());
            format!(
                "{project}  ·  {agent}  ·  {}{}",
                agent_chat_client::work_label(
                    self.state.state.work_state(),
                    self.state.state.active_children(),
                    self.state.state.active_commands()
                ),
                if self.state.online {
                    ""
                } else {
                    "  ·  Host offline"
                }
            )
        } else {
            host.map_or("Choose a host or open a project on this PC.".into(), |h| {
                format!("Connected to {}", h.name)
            })
        };
        let subtitle = if !self.inbox
            && self.state.selected.is_some()
            && let Some((used, capacity)) = self.state.state.context
        {
            format!(
                "{subtitle}  ·  {used}{} tokens",
                capacity.map(|n| format!(" / {n}")).unwrap_or_default()
            )
        } else {
            subtitle
        };
        self.w.set(id::STATUS, &subtitle);
        self.w.set(id::NOTICE, &self.state.notice);
        self.w.set(
            id::RETRY,
            if self.state.retry {
                "Retry"
            } else if self.state.online {
                "Dismiss"
            } else {
                "Reconnect"
            },
        );
        self.refresh_suggestions();
        self.w.set(
            id::INBOX,
            &if self.inbox_rows.is_empty() {
                "Needs You".into()
            } else {
                format!("Needs You ({})", self.inbox_rows.len())
            },
        );
        if let Some(chat) = selected {
            let agent = self
                .state
                .selected
                .as_ref()
                .and_then(|c| {
                    self.state
                        .host
                        .as_ref()?
                        .providers
                        .iter()
                        .find(|p| p.id == c.provider_id)
                })
                .map_or("Agent", |p| p.name.as_str());
            self.transcript.present(&self.w, &self.state.state, agent);
            if self
                .pending_read
                .as_ref()
                .is_some_and(|(id, pos)| *id == chat && reading::ready(pos, self.state.sequence))
                && let Some((_, pos)) = self.pending_read.take()
            {
                self.transcript.restore(&self.w, &pos);
            }
            if self.w.is_active()
                && !self.inbox
                && self.state.sequence > 0
                && self.read.as_ref() != Some(&(chat.clone(), self.state.sequence))
            {
                self.read = Some((chat.clone(), self.state.sequence));
                self.dispatch(Intent::Read(chat, self.state.sequence));
            }
        }
        if self.decision != self.state.state.pending {
            self.decision.clone_from(&self.state.state.pending);
            self.w.set(id::REPLY, "");
            if let Some(d) = &self.decision {
                self.w
                    .set(id::REQUEST, &format!("{}  ·  {}", d.kind.label(), d.prompt));
                self.w.choices(
                    id::CHOICES,
                    false,
                    &d.options
                        .iter()
                        .map(|o| o.label.clone())
                        .collect::<Vec<_>>(),
                    None,
                );
            }
        }
        self.w.set(
            id::ATTACHMENTS,
            &self
                .state
                .draft_parts
                .iter()
                .map(PromptPart::label)
                .collect::<Vec<_>>()
                .join("  ·  "),
        );
        self.render_inspector();
        let active = matches!(
            self.state.state.status,
            TurnStatus::Running | TurnStatus::Waiting { .. }
        );
        self.w.set(id::SEND, if active { "Queue" } else { "Send" });
        let ready = self.state.online && !self.state.busy && !self.state.retry;
        for i in [
            id::SEND,
            id::STEER,
            id::RESPOND,
            id::REPLY_SEND,
            id::SETTINGS,
            id::ATTACH,
            id::TOOLS,
            id::RECOVER,
        ] {
            self.w.enable(i, ready);
        }
        self.w
            .enable(id::STOP, ready && self.state.stoppable_turn().is_some());
        self.w.enable(
            id::UPGRADE,
            ready
                && self
                    .state
                    .worker
                    .as_ref()
                    .is_some_and(|w| w.can_upgrade && w.upgrade_available),
        );
        self.w.enable(
            id::SEND,
            ready
                && !matches!(self.state.state.status, TurnStatus::Unconfirmed { .. })
                && (!self.state.draft.trim().is_empty() || !self.state.draft_parts.is_empty()),
        );
        self.w.enable(
            id::RESPOND,
            ready && self.w.item(id::CHOICES, false).is_some(),
        );
        self.w.enable(
            id::REPLY_SEND,
            ready
                && self
                    .decision
                    .as_ref()
                    .is_some_and(|d| d.validate_reply(&self.w.text(id::REPLY)).is_ok()),
        );
        self.layout();
    }
    fn render_history(&mut self) {
        let rows = self
            .state
            .history
            .iter()
            .map(|h| {
                let mut labels = vec![h.chat.title.clone()];
                if h.pinned {
                    labels.push("Pinned".into());
                }
                if h.unread {
                    labels.push("Unread".into());
                }
                if let Some(live) = self.state.chat_attention(&h.chat.id) {
                    if live.needs_you() {
                        labels.push(
                            live.request
                                .map_or("Needs recovery", RequestKind::label)
                                .into(),
                        );
                    } else if live.state != WorkState::Ready || live.children + live.commands > 0 {
                        labels.push(agent_chat_client::work_label(
                            live.state,
                            live.children,
                            live.commands,
                        ));
                    }
                }
                if !self.history_query.query.is_empty() && !h.snippet.is_empty() {
                    labels.push(h.snippet.replace('\n', " "));
                }
                HistoryRow {
                    chat: h.chat.clone(),
                    seq: if self.history_query.query.is_empty() {
                        0
                    } else {
                        h.sequence
                    },
                    label: labels.join(" · "),
                }
            })
            .collect::<Vec<_>>();
        if rows != self.history {
            let i = rows
                .iter()
                .position(|r| Some(&r.chat.id) == self.state.selected.as_ref().map(|c| &c.id));
            self.w.choices(
                id::LIST,
                true,
                &rows.iter().map(|r| r.label.clone()).collect::<Vec<_>>(),
                i,
            );
            self.history = rows;
        }
    }
    fn render_inbox(&mut self) {
        let mut rows = Vec::new();
        let mut offline = Vec::new();
        for h in self.state.attention_hosts() {
            if let Some(reason) = &h.status {
                let age = h
                    .last_seen
                    .and_then(|v| v.elapsed().ok())
                    .map(|v| format!(" · Last checked {}s ago", v.as_secs()))
                    .unwrap_or_default();
                offline.push(format!("{} · {}{}", h.source.name, reason, age));
            }
            for entry in h.entries.iter().filter(|e| e.needs_you()) {
                let request = entry.request.map_or("Needs recovery", RequestKind::label);
                rows.push(InboxRow {
                    host: h.source.identity.clone(),
                    chat: entry.chat.id.clone(),
                    seq: entry.sequence,
                    online: h.status.is_none(),
                    label: format!(
                        "{request}  ·  {}  ·  {} / {} / {}",
                        entry.chat.title, h.source.name, entry.project, entry.agent
                    ),
                    detail: format!(
                        "{}\r\n\r\n{}",
                        entry.reason,
                        agent_chat_client::work_label(entry.state, entry.children, entry.commands)
                    ),
                });
            }
        }
        if rows != self.inbox_rows {
            let prior = self
                .w
                .item(id::INBOX_LIST, true)
                .and_then(|i| self.inbox_rows.get(i));
            let i = prior
                .and_then(|p| {
                    rows.iter()
                        .position(|r| r.host == p.host && r.chat == p.chat && r.seq == p.seq)
                })
                .or_else(|| (!rows.is_empty()).then_some(0));
            self.w.choices(
                id::INBOX_LIST,
                true,
                &rows.iter().map(|r| r.label.clone()).collect::<Vec<_>>(),
                i,
            );
            self.inbox_rows = rows;
        }
        let selected = self
            .w
            .item(id::INBOX_LIST, true)
            .and_then(|i| self.inbox_rows.get(i));
        let mut detail = selected.map_or_else(
            || {
                if offline.is_empty() {
                    "No requests need your attention."
                } else {
                    "No confirmed open requests."
                }
                .into()
            },
            |r| r.detail.clone(),
        );
        for info in offline {
            detail.push_str("\r\n");
            detail.push_str(&info);
        }
        self.w.set(id::INBOX_DETAIL, &detail);
        self.w.enable(
            id::INBOX_OPEN,
            selected.is_some_and(|r| r.online) && !self.state.busy,
        );
    }
}
