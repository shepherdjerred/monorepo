//! Native WinUI chat window, backed by the shared Rust client worker.
mod controls;
mod dialogs;
mod geometry;
mod input;
mod parity;
mod transcript;

use agent_chat_client::{
    ClientProfile, ClientState, FirstDraft, FirstProject, FirstPrompt, Intent, ReadingPosition,
    SavedWindow, Update,
};
use agent_chat_protocol::{
    Action, ChatCommand, ChatEvent, ChatId, CommandId, DecisionId, Draft, PromptPart, TurnStatus,
    WorkspaceMode,
};
use std::{ffi::OsString, path::PathBuf, process::ExitCode, rc::Rc, sync::mpsc::Sender};
use windows_reactor::*;

#[derive(Clone)]
struct Profile(ClientProfile);

impl PartialEq for Profile {
    fn eq(&self, other: &Self) -> bool {
        self.0.development_scope() == other.0.development_scope()
    }
}

pub(super) fn run(args: impl Iterator<Item = OsString>) -> ExitCode {
    let result = super::windows::parse_profile(args).and_then(|profile| {
        App::run_component::<Desktop>(Profile(profile)).map_err(|e| e.to_string())
    });
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            super::windows::native::alert(
                std::ptr::null_mut(),
                "Agent Chat",
                &error,
                windows_sys::Win32::UI::WindowsAndMessaging::MB_ICONERROR,
            );
            ExitCode::FAILURE
        }
    }
}

enum Msg {
    Parity(parity::Event),
    Updates(Vec<Update>),
    Rendered(transcript::Baked),
    TranscriptInteraction(bool),
    Draft(Rc<str>),
    Reply(Rc<str>),
    Submit(bool),
    Answer(DecisionId, String),
    SubmitReply(DecisionId),
    Search(Rc<str>),
    Select(ChatId),
    PickProject(Option<String>),
    PickAgent(String),
    FirstPickerUnchanged,
    ToggleWorktree,
    New,
    Retry,
    Browse(bool),
    Picked(Result<Option<PathBuf>, String>, bool),
    PasteImage,
    Pasted(Result<Option<Vec<u8>>, String>),
    RemoveFirstAttachment(usize),
    ToggleHistory,
    Scrolled(ScrollViewMetrics),
    LayoutTranscript,
    Jump,
    FocusComposer,
    FocusHistory,
    ComposerFocus(bool),
    FocusPane(bool),
    PaneFocus(usize),
    WindowSize(WindowSize),
    Action(Action),
    Inspect,
    InspectSection(controls::ActivitySection),
    JumpToActivity(u64),
    Recovery(bool),
    SelectHost(usize),
    HostSelectionUnchanged,
    Inbox,
    OpenAttention(agent_chat_client::HostIdentity, ChatId, u64),
    RemoveAttachment(usize),
    Copy(String),
    Copied(Result<(), String>),
    Dialog(dialogs::Dialog),
    DialogFinished(Option<Intent>),
    Dispatch(Intent),
    ToggleArchived,
    Previewed(Result<(), String>),
    Find,
    FindText(Rc<str>),
}

struct Desktop {
    parity: parity::Parity,
    profile: ClientProfile,
    client: ClientState,
    intents: Sender<Intent>,
    compose: ElementRef<TextBox>,
    history_search: ElementRef<TextBox>,
    approval_focus: ElementRef<Button>,
    approval_input: ElementRef<TextBox>,
    inspect_focus: ElementRef<Button>,
    inbox_focus: ElementRef<Button>,
    recovery_focus: ElementRef<Button>,
    find_focus: ElementRef<TextBox>,
    pane_focus: usize,
    composer_focused: bool,
    window_height: f64,
    narrow: bool,
    history_overlay: bool,
    focus_history_generation: usize,
    inspector: bool,
    inspector_section: controls::ActivitySection,
    inbox: bool,
    opening_attention: Option<ChatId>,
    attention_target: Option<(ChatId, u64)>,
    finding: bool,
    find_query: String,
    scroll: ElementRef<ScrollView>,
    _scroll_observation: ElementObservation,
    metrics: ScrollViewMetrics,
    scroll_restore: Option<ReadingPosition>,
    reading: Option<ReadingPosition>,
    layout_revision: u64,
    _root_observer: Option<windows_core::EventRevoker>,
    surface: Option<(u64, geometry::Surface)>,
    follow: bool,
    show_history: bool,
    creating: bool,
    new_chat_draft: FirstDraft,
    pending_first: Option<FirstPrompt>,
    new_chat_in_progress: Option<(CommandId, u64)>,
    draft_revision: u64,
    submitted_revision: Option<u64>,
    project: Option<String>,
    agent: Option<String>,
    worktree: bool,
    reply: String,
    search: String,
    archived: bool,
    preview_directory: Option<tempfile::TempDir>,
    transcript: transcript::Transcript,
}

impl Component for Desktop {
    type Input = Profile;
    type Message = Msg;

    fn create(input: &Profile, context: &ComponentContext<Self>) -> Self {
        let profile = input.0.clone();
        let mut client = ClientState::default();
        let new_chat_draft = profile
            .new_chat_draft()
            .unwrap_or_else(|error| {
                client.notice = error;
                None
            })
            .unwrap_or_default();
        let pending_first = profile.first_prompt().unwrap_or_else(|error| {
            client.notice = error;
            None
        });
        let creating = !new_chat_draft.text.is_empty()
            || !new_chat_draft.files.is_empty()
            || pending_first.is_some();
        client.draft.clone_from(&new_chat_draft.text);
        let (intents, updates) = agent_chat_client::start_with_profile(profile.clone());
        let receiver = context.completion();
        std::thread::spawn(move || {
            while let Ok(update) = updates.recv() {
                let batch = std::iter::once(update)
                    .chain(updates.try_iter().take(127))
                    .collect();
                if !receiver.clone().complete_with(move || Msg::Updates(batch)) {
                    break;
                }
            }
        });
        let compose = ElementRef::new();
        let scroll = ElementRef::new();
        let sender = context.sender();
        let scroll_observation = scroll.observe_view(move |metrics| {
            _ = sender.send(Msg::Scrolled(metrics));
        });
        let completion = context.completion();
        let observer = geometry::observe_root(move |pane| {
            _ = completion
                .clone()
                .complete_with(move || pane.map_or(Msg::LayoutTranscript, Msg::PaneFocus));
        })
        .map_err(|error| {
            client.notice = format!("Could not track the native transcript: {error}");
        })
        .ok();
        Self {
            parity: parity::Parity::default(),
            profile,
            client,
            intents,
            compose,
            history_search: ElementRef::new(),
            approval_focus: ElementRef::new(),
            approval_input: ElementRef::new(),
            inspect_focus: ElementRef::new(),
            inbox_focus: ElementRef::new(),
            recovery_focus: ElementRef::new(),
            find_focus: ElementRef::new(),
            pane_focus: 2,
            composer_focused: false,
            window_height: 640.0,
            narrow: false,
            history_overlay: false,
            focus_history_generation: 0,
            inspector: false,
            inspector_section: controls::ActivitySection::Activity,
            inbox: false,
            opening_attention: None,
            attention_target: None,
            finding: false,
            find_query: String::new(),
            scroll,
            _scroll_observation: scroll_observation,
            metrics: ScrollViewMetrics::default(),
            scroll_restore: None,
            reading: None,
            layout_revision: 0,
            _root_observer: observer,
            surface: None,
            follow: true,
            show_history: true,
            creating,
            agent: new_chat_draft.agent.clone(),
            new_chat_draft,
            pending_first,
            new_chat_in_progress: None,
            draft_revision: 0,
            submitted_revision: None,
            project: None,
            worktree: false,
            reply: String::new(),
            search: String::new(),
            archived: false,
            preview_directory: None,
            transcript: transcript::Transcript::new({
                let completion = context.completion();
                move |batch| {
                    completion
                        .clone()
                        .complete_with(move || Msg::Rendered(batch))
                }
            }),
        }
    }

    fn update(&mut self, message: Msg, context: &ComponentContext<Self>) {
        match message {
            Msg::Parity(event) => self.parity_update(event),
            Msg::Updates(updates) => {
                for update in updates {
                    self.dialog_update(&update, context);
                    self.apply(update);
                }
                self.transcript.update(&self.client);
            }
            Msg::Rendered(baked) => {
                let old = self.transcript.displayed.generation;
                self.transcript.apply(baked);
                if old != self.transcript.displayed.generation {
                    self.retain_reading();
                }
            }
            Msg::TranscriptInteraction(active) => {
                self.transcript.interaction_changed(active);
                if active {
                    self.follow = false;
                }
            }
            Msg::Draft(text) => {
                if self.client.draft != text.as_ref() {
                    self.draft_revision += 1;
                    self.client.draft = text.to_string();
                    self.save_draft();
                }
            }
            Msg::Reply(text) => self.reply = text.to_string(),
            Msg::Submit(steer) => self.submit(steer),
            Msg::Answer(decision_id, option_id) => {
                self.action(Action::Answer {
                    decision_id,
                    option_id,
                });
            }
            Msg::SubmitReply(decision_id) => {
                let text = self.reply.clone();
                self.action(Action::Reply { decision_id, text });
            }
            Msg::Search(text) => {
                self.search = text.to_string();
                self.search_history();
            }
            Msg::Select(id) => {
                self.checkpoint();
                self.creating = false;
                self.history_overlay = false;
                self.inbox = false;
                self.inspector = false;
                self.finding = false;
                self.dispatch(Intent::Select(id));
            }
            Msg::PickProject(id) => self.project = id,
            Msg::FirstPickerUnchanged => {}
            Msg::PickAgent(id) => {
                self.agent = Some(id);
                self.save_draft();
                _ = self.compose.request_focus();
            }
            Msg::ToggleWorktree => self.worktree = !self.worktree,
            Msg::New => {
                self.checkpoint();
                self.reset_initial_chat_choices();
                self.creating = true;
                self.inbox = false;
                self.inspector = false;
                self.finding = false;
                self.history_overlay = false;
                self.project = None;
                self.client.draft.clone_from(&self.new_chat_draft.text);
                _ = self.compose.request_focus();
            }
            Msg::Retry => {
                if self.client.online && self.creating && self.pending_first.is_some() {
                    self.retry_first();
                } else {
                    self.dispatch(if self.client.retry {
                        Intent::Retry
                    } else {
                        Intent::Reconnect
                    });
                }
            }
            Msg::Browse(folder) => {
                _ = context.run_window(move |window| {
                    Msg::Picked(
                        super::windows::dialog::pick(window.as_raw(), folder),
                        folder,
                    )
                });
            }
            Msg::Picked(Ok(Some(path)), true) => {
                self.dispatch(Intent::Register(path.to_string_lossy().into_owned()));
            }
            Msg::Picked(Ok(Some(path)), false) => {
                if let Some(chat) = self.chat_id() {
                    self.dispatch(Intent::Upload(chat, path));
                } else {
                    match agent_chat_client::read_first_attachment(&path) {
                        Ok((name, bytes)) => self.stage_first(name, &bytes),
                        Err(error) => self.client.notice = error,
                    }
                }
            }
            Msg::Picked(Ok(None), _) | Msg::Pasted(Ok(None)) => {}
            Msg::Picked(Err(error), _) | Msg::Pasted(Err(error)) => self.client.notice = error,
            Msg::PasteImage => {
                _ = context.run_window(|window| {
                    Msg::Pasted(super::windows::clipboard::pasted_image(window.as_raw()))
                });
            }
            Msg::Pasted(Ok(Some(bytes))) => {
                if let Some(chat) = self.chat_id() {
                    self.dispatch(Intent::UploadData(chat, "clipboard.png".into(), bytes));
                } else {
                    self.stage_first("clipboard.png".into(), &bytes);
                }
            }
            Msg::RemoveFirstAttachment(index) => {
                if index < self.new_chat_draft.files.len() {
                    let file = self.new_chat_draft.files.remove(index);
                    self.draft_revision += 1;
                    self.save_draft();
                    if let Err(error) = self.profile.discard_first_attachment(&file) {
                        self.client.notice = error;
                    }
                }
            }
            Msg::ToggleHistory => {
                if self.narrow {
                    self.history_overlay = !self.history_overlay;
                } else {
                    self.show_history = !self.show_history;
                }
            }
            Msg::Scrolled(metrics) => self.scrolled(metrics),
            Msg::LayoutTranscript => self.layout_transcript(true),
            Msg::Jump => {
                self.transcript.interaction_changed(false);
                self.follow = true;
                self.scroll_restore = None;
                self.reading = None;
                self.scroll_to(self.metrics.extent_height);
            }
            Msg::Action(action) => self.action(action),
            Msg::FocusComposer => {
                self.pane_focus = 2;
                _ = self.compose.request_focus();
            }
            Msg::FocusHistory => {
                self.show_history = true;
                self.history_overlay = self.narrow;
                self.focus_history_generation += 1;
            }
            Msg::ComposerFocus(focused) => {
                self.composer_focused = focused;
                if focused {
                    self.pane_focus = 2;
                }
            }
            Msg::FocusPane(reverse) => self.focus_pane(reverse),
            Msg::PaneFocus(pane) => self.pane_focus = pane,
            Msg::WindowSize(size) => {
                self.retain_reading();
                self.narrow = size.width < 760.0;
                self.window_height = size.height;
                if !self.narrow {
                    self.history_overlay = false;
                }
            }
            Msg::Inspect => {
                self.inspector = !self.inspector;
                if self.inspector
                    && let Some(id) = self.chat_id()
                {
                    self.inbox = false;
                    self.finding = false;
                    self.dispatch(Intent::InspectWorker(id));
                }
            }
            Msg::InspectSection(section) => self.inspector_section = section,
            Msg::JumpToActivity(sequence) => {
                self.inspector = false;
                self.follow = false;
                self.scroll_restore = Some(ReadingPosition::Event {
                    sequence,
                    utf16_offset: 0,
                    vertical_offset: 0.0,
                });
                self.layout_revision += 1;
            }
            Msg::Recovery(confirmed) => {
                if confirmed
                    && let (Some(id), Some(seq)) =
                        (self.chat_id(), self.client.state.recovery_sequence)
                {
                    self.dispatch(Intent::ResolveRecovery(id, seq));
                }
            }
            Msg::SelectHost(index) => {
                self.checkpoint();
                self.inbox = false;
                self.reset_initial_chat_choices();
                self.reset_history_filters();
                self.search.clear();
                self.archived = false;
                self.dispatch(Intent::SelectHost(index));
            }
            Msg::HostSelectionUnchanged => {}
            Msg::Inbox => {
                self.inbox = !self.inbox;
                if self.inbox {
                    self.history_overlay = false;
                    self.inspector = false;
                    self.finding = false;
                    self.dispatch(Intent::RefreshAttention);
                }
            }
            Msg::OpenAttention(host, chat, seq) => {
                if !self.client.busy {
                    self.checkpoint();
                    self.opening_attention = Some(chat.clone());
                    self.dispatch(Intent::OpenAttention(host, chat, seq));
                }
            }
            Msg::RemoveAttachment(index) => {
                if index < self.client.draft_parts.len() {
                    self.client.draft_parts.remove(index);
                    self.save_draft();
                }
            }
            Msg::Copy(value) => {
                _ = context.run_window(move |window| {
                    Msg::Copied(super::windows::clipboard::copy_text(
                        window.as_raw(),
                        &value,
                    ))
                });
            }
            Msg::Copied(Err(error)) => self.client.notice = error,
            Msg::Copied(Ok(())) => {
                _ = self
                    .compose
                    .request_notification(AutomationNotification::new("Copied to clipboard"));
            }
            Msg::Dialog(dialog) => {
                _ = context
                    .run_window(move |window| Msg::DialogFinished(dialog.show(window.as_raw())));
            }
            Msg::DialogFinished(Some(intent)) => self.dispatch(intent),
            Msg::DialogFinished(None) => {}
            Msg::Dispatch(intent) => self.dispatch(intent),
            Msg::ToggleArchived => {
                self.archived = !self.archived;
                self.search_history();
            }
            Msg::Previewed(Ok(())) => {}
            Msg::Previewed(Err(error)) => self.client.notice = error,
            Msg::Find => {
                if self.chat_id().is_some() {
                    self.finding = !self.finding;
                    if self.finding {
                        self.inspector = false;
                        self.inbox = false;
                    } else {
                        _ = self.compose.request_focus();
                    }
                }
            }
            Msg::FindText(text) => self.find_query = text.to_string(),
        }
    }

    fn view(&self, _input: &Profile, context: &mut ViewContext<Self>) -> View {
        let has_chat = self.chat_id().is_some();
        let content = Grid::new()
            .rows([GridLength::Auto, GridLength::STAR, GridLength::Auto])
            .row_spacing(12.0)
            .margin(Thickness::new(24.0, 18.0, 24.0, 18.0))
            .max_width(910.0)
            .children((
                self.header(context),
                self.transcript_view(has_chat, context),
                self.composer(has_chat, context),
            ))
            .grid_column(1);
        let history_visible = self.history_visible();
        context.window_title("Agent Chat");
        context.on_window_size(context.callback(Msg::WindowSize));
        let layout = (
            self.transcript.displayed.generation,
            self.layout_revision,
            self.inspector,
            self.inbox,
            self.finding,
            self.history_overlay,
            history_visible,
        );
        let sender = context.sender();
        context.use_effect("arrange-transcript", layout, move || {
            _ = sender.send(Msg::LayoutTranscript);
            None
        });
        let compose = self.compose.clone();
        context.use_effect("focus-composer-on-mount", (), move || {
            _ = compose.request_focus();
            None
        });
        let generation = self.focus_history_generation;
        let history_search = self.history_search.clone();
        context.use_effect("focus-history", generation, move || {
            if generation != 0 {
                _ = history_search.request_focus();
            }
            None
        });
        let find = self.find_focus.clone();
        let finding = self.finding;
        context.use_effect("focus-find-in-chat", finding, move || {
            if finding {
                _ = find.request_focus();
            }
            None
        });
        let attention_focus = self.attention_target.as_ref().and_then(|(chat, sequence)| {
            if self.client.busy || self.chat_id().as_ref() != Some(chat) {
                return None;
            }
            if self.client.state.pending_sequence == Some(*sequence) {
                let written = self
                    .client
                    .state
                    .pending
                    .as_ref()
                    .is_some_and(|item| item.accepts_text);
                Some((chat.clone(), *sequence, written, false))
            } else if self.client.state.recovery_sequence == Some(*sequence) {
                Some((chat.clone(), *sequence, false, true))
            } else {
                None
            }
        });
        let choice = self.approval_focus.clone();
        let reply = self.approval_input.clone();
        let recovery = self.recovery_focus.clone();
        context.use_effect("focus-attention", attention_focus.clone(), move || {
            if let Some((_, _, written, needs_recovery)) = &attention_focus {
                if *needs_recovery {
                    _ = recovery.request_focus();
                } else if *written {
                    _ = reply.request_focus();
                } else {
                    _ = choice.request_focus();
                }
            }
            None
        });
        let history_pane = || {
            Border::new()
                .automation_id("chat-pane-0")
                .on_got_focus(context.callback(|_| Msg::PaneFocus(0)))
                .content(self.history(context))
        };
        let grid = if self.narrow && self.history_overlay {
            Grid::new()
                .rows([GridLength::Auto, GridLength::STAR])
                .children((
                    Button::new()
                        .content("Back to conversation")
                        .margin(12.0)
                        .on_click(context.callback(|()| Msg::ToggleHistory)),
                    history_pane().grid_row(1),
                ))
        } else {
            let history: View = if history_visible {
                history_pane().into()
            } else {
                Grid::new().into()
            };
            Grid::new()
                .columns([
                    GridLength::Pixel(if history_visible { 250.0 } else { 0.0 }),
                    GridLength::STAR,
                ])
                .children((history, content))
        };
        Border::new()
            .automation_id("agent-chat-window")
            .on_preview_key_down(self.window_keys(context))
            .content(grid)
            .into()
    }
}

impl Desktop {
    fn dispatch(&mut self, intent: Intent) {
        self.client.dispatch(&self.intents, intent);
    }

    fn chat_id(&self) -> Option<ChatId> {
        if self.creating {
            return None;
        }
        self.client.selected.as_ref().map(|chat| chat.id.clone())
    }

    fn action(&mut self, action: Action) {
        if let Some(chat) = self.chat_id() {
            self.dispatch(Intent::Command(
                chat,
                ChatCommand {
                    id: CommandId::new(),
                    action,
                },
            ));
        }
    }

    fn active(&self) -> bool {
        matches!(
            self.client.state.status,
            TurnStatus::Running | TurnStatus::Waiting { .. }
        )
    }

    fn submit(&mut self, steer: bool) {
        if !self.client.online || self.client.busy {
            return;
        }
        let text = self.client.draft.clone();
        if self.chat_id().is_none() {
            if text.trim().is_empty() && self.new_chat_draft.files.is_empty() {
                return;
            }
            self.create(text);
            return;
        }
        let mut parts = self.client.draft_parts.clone();
        if !text.trim().is_empty() {
            parts.insert(0, PromptPart::Text { text });
        }
        if parts.is_empty() {
            return;
        }
        let action = if steer {
            let Some(turn_id) = self.client.state.provider_turn.clone() else {
                return;
            };
            Action::Steer { turn_id, parts }
        } else if self.active() {
            Action::Enqueue { parts }
        } else {
            Action::Submit { parts }
        };
        self.submitted_revision = Some(self.draft_revision);
        self.action(action);
    }

    fn create(&mut self, text: String) {
        if self.pending_first.is_some() {
            self.client.notice =
                "Resolve the previous first message before sending this draft.".into();
            return;
        }
        let Some(host) = self.client.host.as_ref() else {
            return;
        };
        let project = self
            .project
            .as_ref()
            .and_then(|id| host.projects.iter().find(|p| &p.id == id));
        let agent = self
            .agent
            .as_ref()
            .and_then(|id| host.providers.iter().find(|p| &p.id == id && p.available))
            .or_else(|| {
                let mut available = host.providers.iter().filter(|p| p.available);
                let first = available.next()?;
                available.next().is_none().then_some(first)
            });
        let Some(agent) = agent else {
            let has_agents = host.providers.iter().any(|provider| provider.available);
            self.request_agent_choice(has_agents);
            self.client.notice = if has_agents {
                "Choose an agent for this conversation.".into()
            } else {
                "Set up and sign in to an agent on this host. Your draft is saved.".into()
            };
            return;
        };
        if project.is_none() && !host.scratch_chats {
            self.client.notice = "This host requires a project. Choose one before sending.".into();
            return;
        }
        let Some(host) = self.client.host_identity.clone() else {
            return;
        };
        let options = self.initial_chat_choices();
        let title = if options.title.is_empty() {
            text.lines()
                .find(|line| !line.trim().is_empty())
                .map_or("New conversation", str::trim)
                .chars()
                .take(100)
                .collect()
        } else {
            options.title
        };
        let request = FirstPrompt {
            host,
            creation_id: CommandId::new(),
            submission_id: CommandId::new(),
            provider_id: agent.id.clone(),
            title,
            model: options.model,
            mode: options.mode,
            project: project.map(|project| FirstProject {
                id: project.id.clone(),
                mode: if self.worktree {
                    WorkspaceMode::Worktree
                } else {
                    WorkspaceMode::Existing
                },
            }),
            text,
            files: self.new_chat_draft.files.clone(),
        };
        self.agent = Some(request.provider_id.clone());
        self.pending_first = Some(request);
        self.reset_initial_chat_choices();
        self.retry_first();
    }

    fn retry_first(&mut self) {
        if let Some(prompt) = self.pending_first.clone() {
            self.new_chat_in_progress = Some((prompt.submission_id.clone(), self.draft_revision));
            self.dispatch(Intent::StartChat(prompt));
        }
    }

    fn stage_first(&mut self, name: String, bytes: &[u8]) {
        match self.profile.stage_first_attachment(name, bytes) {
            Ok(file) => {
                self.new_chat_draft.files.push(file);
                self.draft_revision += 1;
                self.save_draft();
            }
            Err(error) => self.client.notice = error,
        }
    }

    fn apply(&mut self, update: Update) {
        match &update {
            Update::Open(chat) if self.opening_attention.as_ref() == Some(&chat.id) => {
                self.creating = false;
                self.inbox = false;
                self.history_overlay = false;
                self.inspector = false;
                self.finding = false;
            }
            Update::RevealAttention(chat, sequence) => {
                self.attention_target = Some((chat.clone(), *sequence));
            }
            Update::Finished => self.opening_attention = None,
            _ => {}
        }
        if let Update::FirstPromptRejected(id) = &update
            && self
                .pending_first
                .as_ref()
                .is_some_and(|prompt| &prompt.submission_id == id)
        {
            self.pending_first = None;
            self.new_chat_in_progress = None;
        }
        let new_chat = matches!(update, Update::Open(_));
        let entered_first = matches!(&update, Update::FirstPromptAccepted { submission_id, .. } if
            self.pending_first.as_ref().is_some_and(|p| &p.submission_id == submission_id));
        let uploaded = matches!(update, Update::Uploaded { .. });
        let sent = matches!(
            update,
            Update::SubmittedParts { .. } | Update::Accepted(Some(_))
        );
        let decision = self
            .client
            .state
            .pending
            .as_ref()
            .map(|pending| pending.id.clone());
        let draft = self.client.draft.clone();
        let sequence = self.client.sequence;
        let announcement = match &update {
            Update::Events { chat, records }
                if Some(chat) == self.chat_id().as_ref()
                    && self.active()
                    && !self.client.restoring =>
            {
                records
                    .iter()
                    .rev()
                    .filter(|record| record.sequence > sequence)
                    .find_map(|record| match &record.event {
                        ChatEvent::TurnFinished => Some("Agent finished."),
                        ChatEvent::Interrupted { .. } | ChatEvent::DeliveryUnconfirmed { .. } => {
                            Some("Agent reply interrupted. Review the conversation.")
                        }
                        _ => None,
                    })
                    .map(str::to_owned)
            }
            _ => None,
        };
        if let Update::Restore { chat, reading, .. } = &update
            && self.chat_id().as_ref() == Some(chat)
        {
            self.scroll_restore = Some(reading.clone());
            self.follow = matches!(reading, ReadingPosition::Latest);
            self.layout_revision += 1;
        }
        if entered_first {
            let prompt = self.pending_first.take();
            let unchanged = self
                .new_chat_in_progress
                .take()
                .is_some_and(|(_, revision)| {
                    revision == self.draft_revision
                        && prompt.as_ref().is_some_and(|prompt| {
                            prompt.text == self.new_chat_draft.text
                                && prompt.files == self.new_chat_draft.files
                        })
                });
            if unchanged {
                self.new_chat_draft.text.clear();
                self.new_chat_draft.files.clear();
                self.client.draft.clear();
            }
            if let Some(prompt) = prompt {
                match self
                    .profile
                    .finish_first_prompt(&prompt.submission_id, &self.new_chat_draft)
                {
                    Ok(()) => {
                        for file in prompt.files {
                            if let Err(error) = self.profile.discard_first_attachment(&file) {
                                self.client.notice = error;
                            }
                        }
                    }
                    Err(error) => {
                        self.pending_first = Some(prompt);
                        self.client.notice = error;
                    }
                }
            }
            self.creating = false;
        }
        self.client.apply(update);
        if self.creating {
            self.client.draft.clone_from(&self.new_chat_draft.text);
            self.client.draft_parts.clear();
        } else if new_chat {
            self.follow = true;
            self.reading = None;
            self.scroll_restore = None;
        }
        if sent && let Some(submitted) = self.submitted_revision.take() {
            if submitted != self.draft_revision {
                self.client.draft = draft;
            }
            self.save_draft();
        }
        if uploaded {
            self.save_draft();
        }
        if self
            .client
            .state
            .pending
            .as_ref()
            .map(|pending| &pending.id)
            != decision.as_ref()
        {
            self.reply.clear();
            if let Some(pending) = self.client.state.pending.as_ref() {
                _ = self
                    .compose
                    .request_notification(AutomationNotification::new(format!(
                        "{}. {}",
                        pending.kind.label(),
                        pending.prompt
                    )));
            }
        }
        if self.client.sequence > sequence
            && let Some(message) = announcement
        {
            _ = self
                .compose
                .request_notification(AutomationNotification::new(message));
        }
    }

    fn save_draft(&mut self) {
        if let Some(chat) = self.chat_id() {
            self.dispatch(Intent::SaveDraft(chat, self.draft()));
        } else {
            self.new_chat_draft.text.clone_from(&self.client.draft);
            self.new_chat_draft.agent.clone_from(&self.agent);
            if let Err(error) = self.profile.save_new_chat_draft(&self.new_chat_draft) {
                self.client.notice = error;
            }
        }
    }

    fn draft(&self) -> Draft {
        Draft {
            text: self.client.draft.clone(),
            parts: self.client.draft_parts.clone(),
        }
    }

    fn checkpoint(&self) {
        if !self.client.restoring
            && let Some(host) = self.client.host_identity.clone()
        {
            let draft = self.draft();
            let reading = self
                .scroll_restore
                .clone()
                .or_else(|| self.reading.clone())
                .unwrap_or(ReadingPosition::Latest);
            let _ = self.profile.save_window(&SavedWindow {
                host,
                chat: self.chat_id(),
                reading,
                unsaved: (self.client.stored_draft.as_ref() != Some(&draft)).then_some(draft),
            });
        }
    }

    fn scroll_to(&self, offset: f64) {
        _ = self.scroll.request_scroll_to(0.0, offset, false, |_| {});
    }

    fn retain_reading(&mut self) {
        if !self.follow && self.scroll_restore.is_none() {
            self.scroll_restore.clone_from(&self.reading);
        }
    }

    fn layout_transcript(&mut self, rebind: bool) {
        if self.inspector || self.finding || self.inbox || self.history_overlay {
            self.surface = None;
            return;
        }
        let doc = &self.transcript.displayed;
        if rebind
            || self
                .surface
                .as_ref()
                .is_none_or(|(generation, _)| *generation != doc.generation)
        {
            self.surface = geometry::Surface::locate(doc).and_then(|surface| {
                surface.arrange(doc)?;
                Some((doc.generation, surface))
            });
        }
        let Some((_, surface)) = &self.surface else {
            return;
        };
        let Some((current, limit)) = surface.scroll_range() else {
            return;
        };
        if let Some(request) = &self.scroll_restore {
            let target = match request {
                ReadingPosition::Latest => limit,
                _ => {
                    let Some(y) = surface.target(doc, request, current) else {
                        return;
                    };
                    y.clamp(0.0, limit)
                }
            };
            self.follow = matches!(request, ReadingPosition::Latest);
            if (target - current).abs() > 0.75 {
                self.scroll_to(target);
                return; // A view-change notification confirms that the request was applied.
            }
            self.scroll_restore = None;
        } else if self.follow && !self.transcript.is_interacting() && (limit - current).abs() > 0.75
        {
            self.scroll_to(limit);
            return;
        }
        self.reading = if self.follow {
            None
        } else {
            surface.capture(doc).or_else(|| self.reading.clone())
        };
    }

    fn scrolled(&mut self, metrics: ScrollViewMetrics) {
        let reflow = metrics.viewport_width != self.metrics.viewport_width
            || metrics.viewport_height != self.metrics.viewport_height
            || metrics.extent_height != self.metrics.extent_height;
        if reflow {
            self.retain_reading();
        }
        if !reflow && self.scroll_restore.is_none() && !self.transcript.is_interacting() {
            self.follow =
                metrics.extent_height - metrics.viewport_height - metrics.vertical_offset < 24.0;
        }
        self.metrics = metrics;
        self.layout_transcript(false);
    }
}

impl Drop for Desktop {
    fn drop(&mut self) {
        self.checkpoint();
    }
}

impl Desktop {
    fn history(&self, context: &ViewContext<Self>) -> Grid {
        let mut items: Vec<View> = self
            .client
            .history
            .iter()
            .map(|entry| {
                let selected = self.chat_id().as_ref() == Some(&entry.chat.id);
                Button::new()
                    .content(
                        TextBlock::new()
                            .text(&entry.chat.title)
                            .text_wrapping(TextWrapping::Wrap),
                    )
                    .horizontal_alignment(HorizontalAlignment::Stretch)
                    .horizontal_content_alignment(HorizontalAlignment::Left)
                    .style(if selected {
                        ButtonStyle::Accent
                    } else {
                        ButtonStyle::Default
                    })
                    .on_click(context.callback({
                        let id = entry.chat.id.clone();
                        move |()| Msg::Select(id.clone())
                    }))
                    .into()
            })
            .collect();
        if items.is_empty() && self.search.is_empty() && !self.archived && !self.filters_active() {
            items.extend(self.client.chats.iter().map(|chat| {
                Button::new()
                    .content(chat.title.as_str())
                    .on_click(context.callback({
                        let id = chat.id.clone();
                        move |()| Msg::Select(id.clone())
                    }))
                    .into()
            }));
        }
        let more: View = if self.client.history_more {
            Button::new()
                .content("Show more")
                .grid_row(2)
                .on_click(context.callback(|()| Msg::Dispatch(Intent::MoreHistory)))
                .into()
        } else {
            Grid::new().into()
        };
        Grid::new()
            .rows([GridLength::Auto, GridLength::STAR, GridLength::Auto])
            .row_spacing(10.0)
            .margin(16.0)
            .children((
                StackPanel::new().spacing(8.0).children((
                    TextBlock::new().text("Chats").font_size(23.0),
                    StackPanel::new()
                        .orientation(Orientation::Horizontal)
                        .spacing(6.0)
                        .children((
                            Button::new()
                                .content("New chat")
                                .on_click(context.callback(|()| Msg::New)),
                            Button::new()
                                .content("Needs You")
                                .on_click(context.callback(|()| Msg::Inbox)),
                        )),
                    TextBox::new()
                        .placeholder_text("Search chats")
                        .element_ref(&self.history_search)
                        .automation_name("Search chats")
                        .text(&self.search)
                        .on_text_changed(context.callback(Msg::Search)),
                    self.history_filters(context),
                    self.host_picker(context),
                    self.host_actions(context),
                    Button::new()
                        .content(if self.archived {
                            "Show active chats"
                        } else {
                            "Archived chats"
                        })
                        .on_click(context.callback(|()| Msg::ToggleArchived)),
                )),
                ScrollView::new()
                    .grid_row(1)
                    .content(StackPanel::new().spacing(4.0).children(items)),
                more,
            ))
    }

    fn header(&self, context: &ViewContext<Self>) -> Grid {
        let title = self
            .client
            .selected
            .as_ref()
            .filter(|_| !self.creating)
            .map_or("New chat", |chat| chat.title.as_str());
        let status = if !self.client.notice.is_empty() {
            self.client.notice.as_str()
        } else if !self.client.online {
            "Connecting to the host…"
        } else if self.active() && !self.creating {
            "Agent is working"
        } else {
            ""
        };
        Grid::new()
            .columns([GridLength::Auto, GridLength::STAR])
            .column_spacing(12.0)
            .children((
                Button::new()
                    .content(if self.history_visible() {
                        "Hide chats"
                    } else {
                        "Show chats"
                    })
                    .on_click(context.callback(|()| Msg::ToggleHistory)),
                StackPanel::new().grid_column(1).spacing(2.0).children((
                    TextBlock::new()
                        .text(title)
                        .font_size(23.0)
                        .text_wrapping(TextWrapping::Wrap),
                    TextBlock::new()
                        .text(self.session_caption())
                        .text_wrapping(TextWrapping::Wrap),
                    TextBlock::new()
                        .text(status)
                        .text_wrapping(TextWrapping::Wrap),
                )),
            ))
    }

    fn transcript_view(&self, has_chat: bool, context: &ViewContext<Self>) -> Grid {
        let panel: Option<(View, usize)> = if self.inbox {
            Some((self.inbox_view(context), 1))
        } else if self.finding && has_chat {
            Some((self.find_view(context).into(), 1))
        } else if self.inspector && has_chat {
            Some((self.inspector_view(context), 4))
        } else {
            None
        };
        if let Some((panel, pane)) = panel {
            return Grid::new().grid_row(1).children((Border::new()
                .automation_id(format!("chat-pane-{pane}"))
                .on_got_focus(context.callback(move |_| Msg::PaneFocus(pane)))
                .content(panel),));
        }
        let body: View = if has_chat {
            self.transcript.view(context)
        } else {
            TextBlock::new()
                .text("Start a conversation")
                .font_size(28.0)
                .horizontal_alignment(HorizontalAlignment::Center)
                .vertical_alignment(VerticalAlignment::Center)
                .into()
        };
        let mut children: Vec<View> = vec![
            Border::new()
                .automation_id("chat-pane-1")
                .on_got_focus(context.callback(|_| Msg::PaneFocus(1)))
                .content(
                    ScrollView::new()
                        .element_ref(&self.scroll)
                        .horizontal_scroll_bar_visibility(ScrollingScrollBarVisibility::Hidden)
                        .content(body)
                        .automation_id("conversation-scroll")
                        .automation_name("Conversation"),
                )
                .into(),
        ];
        if has_chat && !self.follow && !self.inbox && !self.inspector {
            children.push(
                Button::new()
                    .content("Jump to latest")
                    .horizontal_alignment(HorizontalAlignment::Center)
                    .vertical_alignment(VerticalAlignment::Bottom)
                    .on_click(context.callback(|()| Msg::Jump))
                    .into(),
            );
        }
        Grid::new().grid_row(1).children(children)
    }

    fn composer(&self, has_chat: bool, context: &ViewContext<Self>) -> StackPanel {
        let busy = self.client.busy || !self.client.online;
        let mut actions: Vec<View> = vec![
            Button::new()
                .content("Attach file…")
                .is_enabled(!has_chat || !busy)
                .on_click(context.callback(|()| Msg::Browse(false)))
                .into(),
            Button::new()
                .content("Paste image")
                .is_enabled(!has_chat || !busy)
                .on_click(context.callback(|()| Msg::PasteImage))
                .into(),
        ];
        if let Some(chat) = self.chat_id() {
            actions.push(self.workspace_button(chat, context));
            self.conversation_actions(context, &mut actions);
            if self.active() && self.client.state.capabilities.steer {
                actions.push(
                    Button::new()
                        .content("Steer")
                        .is_enabled(!busy)
                        .on_click(context.callback(|()| Msg::Submit(true)))
                        .into(),
                );
            }
        } else if let Some(host) = &self.client.host {
            if !host.projects.is_empty() {
                let selected = self
                    .project
                    .as_ref()
                    .and_then(|id| host.projects.iter().position(|p| &p.id == id))
                    .map_or(Some(0), |index| Some(index + 1));
                let projects: Vec<_> = host.projects.iter().map(|p| p.id.clone()).collect();
                actions.push(
                    ComboBox::new()
                        .automation_name("Project")
                        .items_source(
                            std::iter::once("No project")
                                .chain(host.projects.iter().map(|p| p.name.as_str())),
                        )
                        .selected_index(selected)
                        .on_selection_changed(context.callback(move |index: Option<usize>| {
                            match index.filter(|i| Some(*i) != selected) {
                                Some(0) => Msg::PickProject(None),
                                Some(i) => {
                                    projects.get(i - 1).map_or(Msg::FirstPickerUnchanged, |id| {
                                        Msg::PickProject(Some(id.clone()))
                                    })
                                }
                                None => Msg::FirstPickerUnchanged,
                            }
                        }))
                        .into(),
                );
            }
            if self.client.local {
                actions.push(
                    Button::new()
                        .content("Add project…")
                        .on_click(context.callback(|()| Msg::Browse(true)))
                        .into(),
                );
            }
            if self.project.is_some() {
                actions.push(self.initial_chat_options(context));
                actions.push(
                    Button::new()
                        .content(if self.worktree {
                            "New Git worktree"
                        } else {
                            "Existing folder"
                        })
                        .on_click(context.callback(|()| Msg::ToggleWorktree))
                        .into(),
                );
            }
            let ready: Vec<_> = host
                .providers
                .iter()
                .filter(|provider| provider.available)
                .collect();
            let selected = self
                .agent
                .as_ref()
                .and_then(|id| ready.iter().position(|p| &p.id == id))
                .or_else(|| (ready.len() == 1).then_some(0));
            let ids: Vec<_> = ready.iter().map(|provider| provider.id.clone()).collect();
            if ready.is_empty() {
                actions.push(self.agent_setup(&host.name, context));
            } else {
                actions.push(
                    ComboBox::new()
                        .automation_name("Agent")
                        .element_ref(&self.parity.agent_picker)
                        .placeholder_text("Choose agent")
                        .items_source(ready.iter().map(|provider| provider.name.as_str()))
                        .selected_index(selected)
                        .on_selection_changed(context.callback(move |index: Option<usize>| {
                            index
                                .filter(|i| Some(*i) != selected)
                                .and_then(|i| ids.get(i))
                                .map_or(Msg::FirstPickerUnchanged, |id| Msg::PickAgent(id.clone()))
                        }))
                        .into(),
                );
            }
        }
        let first_pending = !has_chat && self.pending_first.is_some();
        if self.client.retry || !self.client.online || first_pending {
            let label = if !self.client.online {
                "Reconnect"
            } else if first_pending {
                "Retry previous message"
            } else {
                "Retry"
            };
            actions.push(
                Button::new()
                    .content(label)
                    .is_enabled(!self.client.busy)
                    .on_click(context.callback(|()| Msg::Retry))
                    .into(),
            );
        }
        let send = Button::new()
            .content(if has_chat && self.active() {
                "Queue"
            } else {
                "Send"
            })
            .automation_id("send")
            .grid_column(1)
            .style(ButtonStyle::Accent)
            .is_enabled(
                !busy
                    && !first_pending
                    && (!self.client.draft.trim().is_empty()
                        || !self.client.draft_parts.is_empty()
                        || (!has_chat && !self.new_chat_draft.files.is_empty())),
            )
            .on_click(context.callback(|()| Msg::Submit(false)));

        let staged: Vec<View> = if has_chat {
            self.current_attachment_views(context)
        } else {
            self.new_chat_draft
                .files
                .iter()
                .enumerate()
                .map(|(index, file)| {
                    Button::new()
                        .content(file.name.as_str())
                        .automation_name(format!("Remove attachment {}", file.name))
                        .on_click(context.callback(move |()| Msg::RemoveFirstAttachment(index)))
                        .into()
                })
                .collect()
        };

        StackPanel::new()
            .automation_id("chat-pane-2")
            .grid_row(2)
            .spacing(8.0)
            .children((
                Border::new()
                    .automation_id("chat-pane-3")
                    .on_got_focus(context.callback(|_| Msg::PaneFocus(3)))
                    .content(self.approval(has_chat, context)),
                self.queue_view(has_chat, context),
                self.workspace_files(context),
                StackPanel::new()
                    .orientation(Orientation::Horizontal)
                    .spacing(6.0)
                    .children(staged),
                Border::new()
                    .on_got_focus(context.callback(|_| Msg::ComposerFocus(true)))
                    .on_lost_focus(context.callback(|_| Msg::ComposerFocus(false)))
                    .content(
                        TextBox::new()
                            .element_ref(&self.compose)
                            .automation_id("message")
                            .automation_name("Message")
                            .accepts_return(true)
                            .text_wrapping(TextWrapping::Wrap)
                            .placeholder_text("Message")
                            .min_height(72.0)
                            .max_height(200.0)
                            .text(&self.client.draft)
                            .on_text_changed(context.callback(Msg::Draft)),
                    ),
                Grid::new()
                    .columns([GridLength::STAR, GridLength::Auto])
                    .column_spacing(8.0)
                    .children((
                        ScrollView::new().content(
                            StackPanel::new()
                                .orientation(Orientation::Horizontal)
                                .spacing(8.0)
                                .children(actions),
                        ),
                        send,
                    )),
            ))
    }

    fn approval(&self, has_chat: bool, context: &ViewContext<Self>) -> View {
        let Some(request) = self.client.state.pending.as_ref().filter(|_| has_chat) else {
            return Grid::new().into();
        };
        let mut controls: Vec<View> = request
            .options
            .iter()
            .enumerate()
            .map(|(i, option)| {
                let button = Button::new()
                    .content(
                        TextBlock::new()
                            .text(&option.label)
                            .text_wrapping(TextWrapping::Wrap),
                    )
                    .horizontal_alignment(HorizontalAlignment::Left)
                    .is_enabled(self.client.online && !self.client.busy)
                    .on_click(context.callback({
                        let request = request.id.clone();
                        let option = option.id.clone();
                        move |()| Msg::Answer(request.clone(), option.clone())
                    }));
                if i == 0 {
                    button.element_ref(&self.approval_focus)
                } else {
                    button
                }
                .into()
            })
            .collect();
        if request.accepts_text {
            controls.push(
                TextBox::new()
                    .element_ref(&self.approval_input)
                    .placeholder_text("Your answer")
                    .automation_name("Your answer")
                    .text(&self.reply)
                    .on_text_changed(context.callback(Msg::Reply))
                    .into(),
            );
            controls.push(
                Button::new()
                    .content("Send answer")
                    .is_enabled(
                        self.client.online && !self.client.busy && !self.reply.trim().is_empty(),
                    )
                    .on_click(context.callback({
                        let id = request.id.clone();
                        move |()| Msg::SubmitReply(id.clone())
                    }))
                    .into(),
            );
        }
        ScrollView::new()
            .max_height((self.window_height * 0.36).clamp(90.0, 240.0))
            .horizontal_scroll_bar_visibility(ScrollingScrollBarVisibility::Hidden)
            .content(
                StackPanel::new().spacing(8.0).children((
                    TextBlock::new().text(request.kind.label()).font_size(18.0),
                    TextBlock::new()
                        .text(&request.prompt)
                        .text_wrapping(TextWrapping::Wrap)
                        .is_text_selection_enabled(true),
                    StackPanel::new().spacing(8.0).children(controls),
                )),
            )
            .into()
    }
}
