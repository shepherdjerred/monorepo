//! First-run help, conversation filters, and checkout-scoped file references.
use super::*;
use agent_chat_client::{HistoryQuery, HostIdentity};
use agent_chat_protocol::ProviderInfo;

#[derive(Default)]
pub(super) struct Parity {
    pub agent_picker: ElementRef<ComboBox>,
    setup: ElementRef<Button>,
    filters: HistoryQuery,
    workspace: Option<(ChatId, String)>,
    initial: Option<(InitialScope, InitialChatChoices)>,
}

pub(super) enum Event {
    Filter(Filter),
    ToggleWorkspace(ChatId),
    WorkspacePrefix(ChatId, Rc<str>),
    WorkspaceItem(ChatId, String),
    Initial(InitialScope, InitialEdit),
}

#[derive(Clone, Eq, PartialEq)]
pub(super) struct InitialScope {
    host: HostIdentity,
    project: String,
    provider: String,
}

#[derive(Clone, Default)]
pub(super) struct InitialChatChoices {
    pub title: String,
    pub model: Option<String>,
    pub mode: Option<String>,
}

pub(super) enum InitialEdit {
    Title(Rc<str>),
    Model(Option<String>),
    Mode(Option<String>),
}

pub(super) enum Filter {
    Project(Option<String>),
    Agent(Option<String>),
    Status(Option<String>),
    Pinned(bool),
    Unread(bool),
    Clear,
}

impl Desktop {
    fn initial_scope(&self) -> Option<(InitialScope, &ProviderInfo)> {
        if self.pending_first.is_some() {
            return None;
        }
        let catalog = self.client.host.as_ref()?;
        let project = self.project.as_ref()?;
        if !catalog.projects.iter().any(|entry| &entry.id == project) {
            return None;
        }
        let mut available = catalog
            .providers
            .iter()
            .filter(|provider| provider.available);
        let provider = self
            .agent
            .as_ref()
            .and_then(|id| available.clone().find(|provider| &provider.id == id))
            .or_else(|| {
                let first = available.next()?;
                available.next().is_none().then_some(first)
            })?;
        Some((
            InitialScope {
                host: self.client.host_identity.clone()?,
                project: project.clone(),
                provider: provider.id.clone(),
            },
            provider,
        ))
    }

    pub(super) fn initial_chat_choices(&self) -> InitialChatChoices {
        let Some((scope, provider)) = self.initial_scope() else {
            return InitialChatChoices::default();
        };
        let Some((_, choices)) = self
            .parity
            .initial
            .as_ref()
            .filter(|(owner, _)| owner == &scope)
        else {
            return InitialChatChoices::default();
        };
        InitialChatChoices {
            title: choices.title.trim().to_owned(),
            model: choices
                .model
                .clone()
                .filter(|model| provider.models.contains(model)),
            mode: choices
                .mode
                .clone()
                .filter(|mode| provider.modes.contains(mode)),
        }
    }

    pub(super) fn reset_initial_chat_choices(&mut self) {
        self.parity.initial = None;
    }

    pub(super) fn initial_chat_options(&self, context: &ViewContext<Self>) -> View {
        let Some((scope, provider)) = self.initial_scope() else {
            return Grid::new().into();
        };
        let selected = self
            .parity
            .initial
            .as_ref()
            .filter(|(owner, _)| owner == &scope)
            .map(|(_, choices)| choices);
        let title = TextBox::new()
            .placeholder_text("Optional conversation title")
            .automation_name("Conversation title")
            .text(selected.map_or("", |choices| choices.title.as_str()))
            .on_text_changed(context.callback({
                let scope = scope.clone();
                move |title: Rc<str>| {
                    Msg::Parity(Event::Initial(scope.clone(), InitialEdit::Title(title)))
                }
            }));
        let mut fields: Vec<View> = vec![title.into()];
        for (label, options, current, edit) in [
            (
                "Initial model",
                &provider.models,
                selected.and_then(|choices| choices.model.as_deref()),
                InitialEdit::Model as fn(_) -> _,
            ),
            (
                "Initial mode",
                &provider.modes,
                selected.and_then(|choices| choices.mode.as_deref()),
                InitialEdit::Mode,
            ),
        ] {
            if options.is_empty() {
                continue;
            }
            let scope = scope.clone();
            fields.push(
                choice_picker(
                    label,
                    "CLI default",
                    options.iter().map(|value| (value.as_str(), value.as_str())),
                    current,
                    move |value| Event::Initial(scope.clone(), edit(value)),
                    context,
                )
                .into(),
            );
        }
        Button::new()
            .content("Chat options")
            .flyout_with(Flyout::rich(
                StackPanel::new().spacing(8.0).children(fields),
            ))
    }

    pub(super) fn filters_active(&self) -> bool {
        self.parity.filters != HistoryQuery::default()
    }

    pub(super) fn search_history(&mut self) {
        let mut query = self.parity.filters.clone();
        query.query.clone_from(&self.search);
        query.archived = self.archived;
        self.dispatch(Intent::Search(query));
    }

    pub(super) fn reset_history_filters(&mut self) {
        self.parity.filters = HistoryQuery::default();
    }

    pub(super) fn request_agent_choice(&self, has_agents: bool) {
        if has_agents {
            _ = self.parity.agent_picker.request_focus();
        } else {
            _ = self.parity.setup.request_focus();
        }
    }

    pub(super) fn agent_setup(&self, host_name: &str, context: &ViewContext<Self>) -> View {
        Button::new()
            .element_ref(&self.parity.setup)
            .content("Set up an agent")
            .flyout_with(Flyout::rich(
                StackPanel::new().spacing(8.0).children((
                    TextBlock::new()
                        .text(format!(
                            "Install and sign in to a supported CLI on {host_name}."
                        ))
                        .text_wrapping(TextWrapping::Wrap)
                        .max_width(320.0),
                    setup_link(
                        "Set up Codex CLI",
                        "https://learn.chatgpt.com/docs/codex/cli",
                    ),
                    setup_link(
                        "Set up Claude Code",
                        "https://code.claude.com/docs/en/quickstart",
                    ),
                    Button::new()
                        .content("Check again")
                        .on_click(context.callback(|()| Msg::Dispatch(Intent::Reconnect))),
                )),
            ))
    }

    pub(super) fn history_filters(&self, context: &ViewContext<Self>) -> View {
        let Some(host) = &self.client.host else {
            return Grid::new().into();
        };
        let filters = &self.parity.filters;
        Button::new()
            .content("Filter chats")
            .flyout_with(Flyout::rich(
                StackPanel::new().spacing(8.0).children((
                    filter_picker(
                        "Project",
                        "All projects",
                        host.projects
                            .iter()
                            .map(|project| (project.name.as_str(), project.id.as_str())),
                        filters.project_id.as_deref(),
                        Filter::Project,
                        context,
                    ),
                    filter_picker(
                        "Agent",
                        "All agents",
                        host.providers
                            .iter()
                            .map(|agent| (agent.name.as_str(), agent.id.as_str())),
                        filters.provider_id.as_deref(),
                        Filter::Agent,
                        context,
                    ),
                    filter_picker(
                        "State",
                        "All states",
                        [
                            ("Idle", "idle"),
                            ("Running", "running"),
                            ("Waiting", "waiting"),
                            ("Interrupted", "interrupted"),
                            ("Delivery uncertain", "unconfirmed"),
                        ],
                        filters.status.as_deref(),
                        Filter::Status,
                        context,
                    ),
                    filter_picker(
                        "Pinned",
                        "All chats",
                        [("Pinned only", "pinned")],
                        filters.pinned.filter(|enabled| *enabled).map(|_| "pinned"),
                        |value| Filter::Pinned(value.is_some()),
                        context,
                    ),
                    filter_picker(
                        "Unread",
                        "All chats",
                        [("Unread only", "unread")],
                        filters.unread.filter(|enabled| *enabled).map(|_| "unread"),
                        |value| Filter::Unread(value.is_some()),
                        context,
                    ),
                    Button::new()
                        .content("Clear filters")
                        .on_click(context.callback(|()| Msg::Parity(Event::Filter(Filter::Clear)))),
                )),
            ))
    }

    pub(super) fn workspace_button(&self, chat: ChatId, context: &ViewContext<Self>) -> View {
        let opened = self
            .parity
            .workspace
            .as_ref()
            .is_some_and(|(id, _)| id == &chat);
        Button::new()
            .content(if opened {
                "Close workspace files"
            } else {
                "Add workspace file"
            })
            .is_enabled(self.client.online)
            .on_click(context.callback(move |()| Msg::Parity(Event::ToggleWorkspace(chat.clone()))))
            .into()
    }

    pub(super) fn workspace_files(&self, context: &ViewContext<Self>) -> View {
        let Some((chat, prefix)) = self
            .parity
            .workspace
            .as_ref()
            .filter(|(id, _)| self.chat_id().as_ref() == Some(id))
        else {
            return Grid::new().into();
        };
        let results: Vec<View> = if &self.client.file_query == prefix {
            self.client
                .files
                .iter()
                .map(|path| {
                    let chat = chat.clone();
                    let result = path.clone();
                    Button::new()
                        .content(
                            TextBlock::new()
                                .text(path)
                                .text_wrapping(TextWrapping::Wrap),
                        )
                        .horizontal_alignment(HorizontalAlignment::Stretch)
                        .horizontal_content_alignment(HorizontalAlignment::Left)
                        .on_click(context.callback(move |()| {
                            Msg::Parity(Event::WorkspaceItem(chat.clone(), result.clone()))
                        }))
                        .into()
                })
                .collect()
        } else {
            Vec::new()
        };
        StackPanel::new()
            .spacing(4.0)
            .children((
                TextBox::new()
                    .automation_name("Workspace file path")
                    .placeholder_text("Type a path in the workspace")
                    .text(prefix)
                    .on_text_changed(context.callback({
                        let chat = chat.clone();
                        move |prefix: Rc<str>| {
                            Msg::Parity(Event::WorkspacePrefix(chat.clone(), prefix))
                        }
                    })),
                ScrollView::new()
                    .max_height(144.0)
                    .content(StackPanel::new().spacing(4.0).children(results)),
            ))
            .into()
    }

    pub(super) fn parity_update(&mut self, event: Event) {
        match event {
            Event::Initial(scope, edit)
                if self
                    .initial_scope()
                    .is_some_and(|(current, _)| current == scope) =>
            {
                if self
                    .parity
                    .initial
                    .as_ref()
                    .is_none_or(|(owner, _)| owner != &scope)
                {
                    self.parity.initial = Some((scope, InitialChatChoices::default()));
                }
                if let Some((_, choices)) = &mut self.parity.initial {
                    match edit {
                        InitialEdit::Title(title) => {
                            choices.title = title.chars().take(120).collect()
                        }
                        InitialEdit::Model(model) => choices.model = model,
                        InitialEdit::Mode(mode) => choices.mode = mode,
                    }
                }
            }
            Event::Filter(filter) => {
                match filter {
                    Filter::Project(project) => self.parity.filters.project_id = project,
                    Filter::Agent(agent) => self.parity.filters.provider_id = agent,
                    Filter::Status(status) => self.parity.filters.status = status,
                    Filter::Pinned(pinned) => self.parity.filters.pinned = pinned.then_some(true),
                    Filter::Unread(unread) => self.parity.filters.unread = unread.then_some(true),
                    Filter::Clear => self.reset_history_filters(),
                }
                self.search_history();
            }
            Event::ToggleWorkspace(chat) if self.chat_id().as_ref() == Some(&chat) => {
                if self
                    .parity
                    .workspace
                    .as_ref()
                    .is_some_and(|(id, _)| id == &chat)
                {
                    self.parity.workspace = None;
                    _ = self.compose.request_focus();
                } else {
                    self.parity.workspace = Some((chat.clone(), String::new()));
                    self.dispatch(Intent::Files(chat, String::new()));
                }
            }
            Event::WorkspacePrefix(chat, prefix) if self.chat_id().as_ref() == Some(&chat) => {
                if let Some((id, previous)) = &mut self.parity.workspace
                    && id == &chat
                    && previous != prefix.as_ref()
                {
                    *previous = prefix.to_string();
                    self.dispatch(Intent::Files(chat, prefix.to_string()));
                }
            }
            Event::WorkspaceItem(chat, path) if self.chat_id().as_ref() == Some(&chat) => {
                let matches = self.parity.workspace.as_ref().is_some_and(|(id, prefix)| {
                    id == &chat
                        && prefix == &self.client.file_query
                        && self.client.files.contains(&path)
                });
                if !matches {
                    return;
                }
                if path.ends_with('/') {
                    self.parity_update(Event::WorkspacePrefix(chat, Rc::from(path)));
                } else {
                    let part = PromptPart::Resource { path };
                    if !self.client.draft_parts.contains(&part) {
                        self.client.draft_parts.push(part);
                        self.draft_revision += 1;
                        self.save_draft();
                    }
                    self.parity.workspace = None;
                    _ = self.compose.request_focus();
                }
            }
            _ => {}
        }
    }
}

fn setup_link(label: &'static str, url: &'static str) -> View {
    match HyperlinkButton::new().content(label).navigate_uri(url) {
        Ok(link) => link.into(),
        Err(_) => TextBlock::new()
            .text(url)
            .is_text_selection_enabled(true)
            .into(),
    }
}

fn filter_picker<'a>(
    label: &'static str,
    all: &'static str,
    items: impl IntoIterator<Item = (&'a str, &'a str)>,
    current: Option<&str>,
    filter: fn(Option<String>) -> Filter,
    context: &ViewContext<Desktop>,
) -> ComboBox {
    choice_picker(
        label,
        all,
        items,
        current,
        move |value| Event::Filter(filter(value)),
        context,
    )
}

fn choice_picker<'a>(
    label: &'static str,
    all: &'static str,
    items: impl IntoIterator<Item = (&'a str, &'a str)>,
    current: Option<&str>,
    event: impl Fn(Option<String>) -> Event + 'static,
    context: &ViewContext<Desktop>,
) -> ComboBox {
    let (labels, values): (Vec<_>, Vec<_>) = items
        .into_iter()
        .map(|(label, value)| (label, Some(value.to_owned())))
        .unzip();
    let values = std::iter::once(None).chain(values).collect::<Vec<_>>();
    let selected = values
        .iter()
        .position(|value| value.as_deref() == current)
        .or(Some(0));
    ComboBox::new()
        .header(label)
        .selected_index(selected)
        .items_source(std::iter::once(all).chain(labels))
        .on_selection_changed(context.callback(move |index: Option<usize>| {
            index
                .filter(|i| Some(*i) != selected)
                .and_then(|i| values.get(i))
                .map_or(Msg::FirstPickerUnchanged, |value| {
                    Msg::Parity(event(value.clone()))
                })
        }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_send_saved_before_project_options_still_uses_cli_defaults()
    -> Result<(), serde_json::Error> {
        let snapshot: FirstPrompt = serde_json::from_str(
            r#"{
            "host":{"kind":"local","certificate_sha256":"fingerprint"},
            "creation_id":"saved-create","submission_id":"saved-send","provider_id":"codex",
            "project":{"id":"work","mode":"existing"},"title":"Saved chat",
            "text":"Draft text","files":[]
        }"#,
        )?;
        assert_eq!((snapshot.model, snapshot.mode), (None, None));
        assert_eq!(snapshot.text, "Draft text");
        Ok(())
    }
}
