use super::*;
use agent_chat_protocol::{
    ActivityItem, ActivityKind, ChatPatch, ControlAction, SessionOption, UpgradeWorker,
};
use dialogs::{Dialog, ForkMode, ForkSource};

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(super) enum ActivitySection {
    #[default]
    Activity,
    Agents,
    Plan,
    Changes,
}

impl ActivitySection {
    const ALL: [Self; 4] = [Self::Activity, Self::Agents, Self::Plan, Self::Changes];

    fn label(self) -> &'static str {
        match self {
            Self::Activity => "Activity",
            Self::Agents => "Agents",
            Self::Plan => "Plan",
            Self::Changes => "Changes",
        }
    }

    fn includes(self, item: &ActivityItem) -> bool {
        match self {
            Self::Activity => true,
            Self::Agents => item.kind == ActivityKind::Agent,
            Self::Plan => item.kind == ActivityKind::Plan,
            Self::Changes => !item.patches.is_empty() || item.turn_patch.is_some(),
        }
    }
}

impl Desktop {
    pub(super) fn session_caption(&self) -> String {
        let Some(provider) = self
            .chat_id()
            .and(self.client.selected.as_ref())
            .map(|chat| chat.provider_id.as_str())
            .or(self.agent.as_deref())
        else {
            return String::new();
        };
        let options = if self.chat_id().is_some() {
            self.client.state.capabilities.options.as_slice()
        } else {
            &[]
        };
        let name = self
            .client
            .host
            .as_ref()
            .and_then(|host| host.providers.iter().find(|entry| entry.id == provider))
            .map_or(provider, |entry| entry.name.as_str());
        let mut caption = vec![name.to_owned()];
        let setting = |id| options.iter().find(|option| option.id == id);
        if let Some(model) = setting("model")
            .or_else(|| {
                options
                    .iter()
                    .find(|o| o.category.as_deref() == Some("model"))
            })
            .and_then(setting_value)
        {
            caption.push(model.to_owned());
        }
        let mode = if provider == "codex" {
            setting("approvalPolicy").or_else(|| setting("permissions"))
        } else {
            setting("mode").or_else(|| {
                options
                    .iter()
                    .find(|o| o.category.as_deref() == Some("mode"))
            })
        };
        if let Some((option, value)) =
            mode.and_then(|option| setting_value(option).map(|v| (option, v)))
        {
            caption.push(format!("{}: {value}", option.label));
        } else {
            caption.push("CLI default".into());
        }
        caption.join(" · ")
    }

    pub(super) fn history_visible(&self) -> bool {
        self.show_history && !self.narrow
    }

    pub(super) fn focus_pane(&mut self, reverse: bool) {
        let history_overlays = self.narrow && self.history_overlay;
        let has_chat = self.chat_id().is_some();
        let show_inspector = has_chat && self.inspector && !self.inbox && !self.finding;
        let available = [
            self.history_visible() || history_overlays,
            !history_overlays && !show_inspector && (has_chat || self.inbox),
            !history_overlays,
            !history_overlays && has_chat && self.client.state.pending.is_some(),
            !history_overlays && show_inspector,
        ];
        for _ in 0..available.len() {
            self.pane_focus = if reverse {
                (self.pane_focus + available.len() - 1) % available.len()
            } else {
                (self.pane_focus + 1) % available.len()
            };
            if !available[self.pane_focus] {
                continue;
            }
            if super::geometry::focus_previous(self.pane_focus) {
                break;
            }
            let queued = match self.pane_focus {
                0 => self.history_search.request_focus(),
                1 if self.finding => self.find_focus.request_focus(),
                1 if self.inbox => self.inbox_focus.request_focus(),
                1 => self.scroll.request_focus(),
                2 => self.compose.request_focus(),
                3 if self
                    .client
                    .state
                    .pending
                    .as_ref()
                    .is_some_and(|request| request.accepts_text) =>
                {
                    self.approval_input.request_focus()
                }
                3 => self.approval_focus.request_focus(),
                _ => self.inspect_focus.request_focus(),
            };
            if queued {
                break;
            }
        }
    }

    pub(super) fn window_keys(&self, context: &ViewContext<Self>) -> RoutedCallback<KeyEventInfo> {
        let sender = context.sender();
        let composing = self.composer_focused;
        let allow_send = self.client.online && !self.client.busy;
        RoutedCallback::new(move |key: KeyEventInfo| {
            let ctrl = key.modifiers.contains(InputModifiers::CONTROL);
            let shift = key.modifiers.contains(InputModifiers::SHIFT);
            let alt = key.modifiers.contains(InputModifiers::ALT);
            let message = match key.original_key {
                VirtualKey(0x75) if !ctrl && !alt => Msg::FocusPane(shift), // F6
                VirtualKey::N if ctrl => Msg::New,
                VirtualKey::L if ctrl => Msg::FocusComposer,
                VirtualKey::K if ctrl => Msg::FocusHistory,
                VirtualKey(0x32) if ctrl => Msg::Inbox,
                VirtualKey::I if ctrl => Msg::Inspect,
                VirtualKey::F if ctrl => Msg::Find,
                VirtualKey::O if ctrl => Msg::Browse(true),
                VirtualKey::ENTER
                    if allow_send
                        && composing
                        && key.key == VirtualKey::ENTER
                        && !shift
                        && !ctrl
                        && !alt
                        && !key.status.was_down
                        && !input::ime_is_composing() =>
                {
                    Msg::Submit(false)
                }
                VirtualKey::V
                    if composing
                        && ctrl
                        && !shift
                        && !alt
                        && super::super::windows::clipboard::has_image() =>
                {
                    Msg::PasteImage
                }
                _ => return false,
            };
            sender.send(message)
        })
    }

    pub(super) fn host_picker(&self, context: &ViewContext<Self>) -> ComboBox {
        let selected = self.client.index;
        ComboBox::new()
            .automation_name("Agent host")
            .horizontal_alignment(HorizontalAlignment::Stretch)
            .items_source(self.client.hosts.iter().map(String::as_str))
            .selected_index(selected)
            .on_selection_changed(context.callback(move |index: Option<usize>| {
                // Native initialization can echo the selected index.
                match index.filter(|index| Some(*index) != selected) {
                    Some(index) => Msg::SelectHost(index),
                    None => Msg::HostSelectionUnchanged,
                }
            }))
    }

    pub(super) fn host_actions(&self, context: &ViewContext<Self>) -> View {
        let mut commands = vec![
            Button::new()
                .content("Connect to a host…")
                .on_click(context.callback(|()| Msg::Dialog(Dialog::Pair)))
                .into(),
        ];
        if self.client.hosts_locked {
            commands.push(
                Button::new()
                    .content("Unlock saved hosts")
                    .on_click(context.callback(|()| Msg::Dispatch(Intent::UnlockHosts)))
                    .into(),
            );
        }
        if self.client.local && self.client.online {
            commands.push(
                Button::new()
                    .content("Pair another device")
                    .on_click(context.callback(|()| Msg::Dispatch(Intent::Share)))
                    .into(),
            );
            commands.push(
                Button::new()
                    .content("Linked agent hosts")
                    .on_click(context.callback(|()| Msg::Dispatch(Intent::LinkedHosts)))
                    .into(),
            );
        } else if let Some(index) = self.client.index {
            commands.push(
                Button::new()
                    .content("Forget host…")
                    .on_click(context.callback(move |()| Msg::Dialog(Dialog::Forget(index))))
                    .into(),
            );
        }
        Button::new()
            .content("Manage hosts")
            .flyout_with(Flyout::rich(
                StackPanel::new().spacing(8.0).children(commands),
            ))
    }

    pub(super) fn dialog_update(&mut self, update: &Update, context: &ComponentContext<Self>) {
        let dialog = match update {
            Update::Sharing { addr, pin, code } => Dialog::Details(
                "Pair another device".into(),
                format!(
                    "Host address\r\n{addr}\r\n\r\nCertificate fingerprint\r\n{pin}\r\n\r\nOne-time code\r\n{code}"
                ),
            ),
            Update::LinkedHosts(peers) => Dialog::ManageLinks(peers.clone()),
            Update::LinkInvitation(invite, url) => Dialog::Details(
                "Invite an agent host".into(),
                format!(
                    "Host address\r\n{url}\r\n\r\nCertificate fingerprint\r\n{}\r\n\r\nOne-time code\r\n{}",
                    invite.certificate_sha256, invite.code
                ),
            ),
            Update::LinkAddress(address) => Dialog::AcceptLink(address.clone()),
            Update::Preview { chat, file, bytes } if self.chat_id().as_ref() == Some(chat) => {
                let result = self.prepare_preview(file, bytes);
                if let Err(error) = result {
                    self.client.notice = error;
                } else if let Ok(Preview::File(path)) = result {
                    _ = context.run_window(move |window| {
                        Msg::Previewed(super::super::windows::native::open_preview(
                            window.as_raw(),
                            &path,
                        ))
                    });
                } else if let Ok(Preview::Text(text)) = result {
                    let dialog = Dialog::Details(file.name.clone(), text);
                    _ = context.run_window(move |window| {
                        Msg::DialogFinished(dialog.show(window.as_raw()))
                    });
                }
                return;
            }
            _ => return,
        };
        _ = context.run_window(move |window| Msg::DialogFinished(dialog.show(window.as_raw())));
    }

    fn prepare_preview(
        &mut self,
        file: &agent_chat_protocol::AttachmentRef,
        bytes: &[u8],
    ) -> Result<Preview, String> {
        use std::io::Write;
        let suffix = match file.mime.as_str() {
            "text/plain" => {
                return String::from_utf8(bytes.to_vec())
                    .map(Preview::Text)
                    .map_err(|e| e.to_string());
            }
            "image/png" => ".png",
            "image/jpeg" => ".jpg",
            "image/gif" => ".gif",
            "image/webp" => ".webp",
            "application/pdf" => ".pdf",
            _ => return Err("No preview is available for this file type.".into()),
        };
        if self.preview_directory.is_none() {
            self.preview_directory = Some(tempfile::tempdir().map_err(|e| e.to_string())?);
        }
        let directory = self
            .preview_directory
            .as_ref()
            .ok_or("Preview directory is unavailable.")?;
        let mut content = tempfile::Builder::new()
            .prefix("attachment-")
            .suffix(suffix)
            .tempfile_in(directory.path())
            .map_err(|e| e.to_string())?;
        content.write_all(bytes).map_err(|e| e.to_string())?;
        let (_, path) = content.keep().map_err(|e| e.to_string())?;
        Ok(Preview::File(path))
    }

    pub(super) fn inbox_view(&self, context: &ViewContext<Self>) -> View {
        let mut items: Vec<View> = Vec::new();
        for host in self.client.attention_hosts() {
            for entry in host.entries.iter().filter(|entry| entry.needs_you()) {
                let identity = host.source.identity.clone();
                let id = entry.chat.id.clone();
                let sequence = entry.sequence;
                items.push(
                    Button::new()
                        .content(
                            StackPanel::new().children((
                                TextBlock::new().text(&entry.chat.title).font_size(17.0),
                                TextBlock::new()
                                    .text(&entry.reason)
                                    .text_wrapping(TextWrapping::Wrap),
                            )),
                        )
                        .horizontal_alignment(HorizontalAlignment::Stretch)
                        .horizontal_content_alignment(HorizontalAlignment::Left)
                        .is_enabled(!self.client.busy)
                        .on_click(context.callback(move |()| {
                            Msg::OpenAttention(identity.clone(), id.clone(), sequence)
                        }))
                        .into(),
                );
            }
        }
        if items.is_empty() {
            items.push(
                TextBlock::new()
                    .text("No conversations need a response.")
                    .into(),
            );
        }
        Grid::new()
            .rows([GridLength::Auto, GridLength::STAR])
            .row_spacing(12.0)
            .children((
                StackPanel::new().spacing(8.0).children((
                    TextBlock::new().text("Needs You").font_size(23.0),
                    Button::new()
                        .element_ref(&self.inbox_focus)
                        .content("Close Needs You")
                        .on_click(context.callback(|()| Msg::Inbox)),
                )),
                ScrollView::new()
                    .grid_row(1)
                    .content(StackPanel::new().spacing(10.0).children(items)),
            ))
            .into()
    }

    pub(super) fn find_view(&self, context: &ViewContext<Self>) -> Grid {
        let query = self.find_query.trim().to_lowercase();
        let matches: Vec<View> = if query.is_empty() {
            Vec::new()
        } else {
            self.client
                .state
                .messages
                .iter()
                .filter(|message| message.text.to_lowercase().contains(&query))
                .map(|message| {
                    Expander::new()
                        .header(match message.role {
                            agent_chat_protocol::Role::User => "You",
                            agent_chat_protocol::Role::Assistant => "Agent",
                            agent_chat_protocol::Role::Tool => "Tool",
                            agent_chat_protocol::Role::System => "Status",
                        })
                        .content(
                            TextBlock::new()
                                .text(&message.text)
                                .text_wrapping(TextWrapping::Wrap)
                                .is_text_selection_enabled(true),
                        )
                        .is_expanded(true)
                        .into()
                })
                .collect()
        };
        Grid::new()
            .rows([GridLength::Auto, GridLength::Auto, GridLength::STAR])
            .row_spacing(8.0)
            .children((
                Grid::new()
                    .columns([GridLength::STAR, GridLength::Auto])
                    .column_spacing(8.0)
                    .children((
                        TextBox::new()
                            .placeholder_text("Find in conversation")
                            .automation_name("Find in conversation")
                            .element_ref(&self.find_focus)
                            .text(&self.find_query)
                            .on_text_changed(context.callback(Msg::FindText)),
                        Button::new()
                            .grid_column(1)
                            .content("Close find")
                            .on_click(context.callback(|()| Msg::Find)),
                    )),
                TextBlock::new().grid_row(1).text(if query.is_empty() {
                    String::new()
                } else {
                    format!("{} matching messages", matches.len())
                }),
                ScrollView::new()
                    .grid_row(2)
                    .content(StackPanel::new().spacing(8.0).children(matches)),
            ))
    }

    pub(super) fn inspector_view(&self, context: &ViewContext<Self>) -> View {
        let selected = ActivitySection::ALL
            .iter()
            .position(|section| *section == self.inspector_section);
        let filters = ComboBox::new()
            .automation_name("Activity section")
            .items_source(ActivitySection::ALL.map(ActivitySection::label))
            .selected_index(selected)
            .on_selection_changed(context.callback(move |index: Option<usize>| {
                index
                    .filter(|i| Some(*i) != selected)
                    .and_then(|i| ActivitySection::ALL.get(i))
                    .map_or(Msg::FirstPickerUnchanged, |section| {
                        Msg::InspectSection(*section)
                    })
            }));
        let heading = StackPanel::new()
            .orientation(Orientation::Horizontal)
            .spacing(10.0)
            .children((
                Button::new()
                    .content("Close inspector")
                    .element_ref(&self.inspect_focus)
                    .on_click(context.callback(|()| Msg::Inspect)),
                filters,
            ));
        let mut items: Vec<View> = Vec::new();
        if let Some(worker) = &self.client.worker {
            let version = worker.worker_build.as_deref().unwrap_or("Unavailable");
            items.push(
                TextBlock::new()
                    .text(format!(
                        "Conversation worker {version}\nCoordinator {}",
                        worker.coordinator_build
                    ))
                    .text_wrapping(TextWrapping::Wrap)
                    .into(),
            );
            if worker.can_upgrade
                && worker.upgrade_available
                && let (Some(chat), Some(expected_build)) =
                    (self.chat_id(), worker.worker_build.clone())
            {
                items.push(
                    Button::new()
                        .content("Upgrade idle worker")
                        .on_click(context.callback(move |()| {
                            Msg::Dispatch(Intent::UpgradeWorker(
                                chat.clone(),
                                UpgradeWorker {
                                    expected_build: expected_build.clone(),
                                },
                            ))
                        }))
                        .into(),
                );
            }
        }
        let activity = self
            .client
            .state
            .activity
            .iter()
            .zip(&self.client.state.activity_sequences)
            .rev()
            .filter(|(item, _)| self.inspector_section.includes(item))
            .map(|(item, sequence)| {
                keyed(
                    item.id.as_str(),
                    self.activity_row(item, *sequence, context),
                )
            })
            .collect::<Vec<_>>();
        if activity.is_empty() {
            items.push(TextBlock::new().text("No activity in this section.").into());
        }
        Grid::new()
            .rows([GridLength::Auto, GridLength::STAR])
            .row_spacing(12.0)
            .children((
                heading,
                ScrollView::new()
                    .grid_row(1)
                    .content(StackPanel::new().spacing(12.0).children((
                        StackPanel::new().spacing(8.0).children(items),
                        StackPanel::new().spacing(8.0).keyed_children(activity),
                    ))),
            ))
            .into()
    }

    fn activity_row(
        &self,
        item: &ActivityItem,
        sequence: u64,
        context: &ViewContext<Self>,
    ) -> Expander {
        let mut details: Vec<View> = vec![selectable_text(&item.body).into()];
        for file in &item.patches {
            details.push(
                Expander::new()
                    .header(file.path.as_str())
                    .content(selectable_text(&file.patch))
                    .into(),
            );
        }
        let turn_patch = item.turn_patch.as_ref().and_then(|patch| {
            item.turn_id
                .as_ref()
                .and_then(|turn| self.client.state.turn_patches.get(turn))
                .or(Some(patch))
        });
        if let Some(patch) = turn_patch {
            details.push(
                Expander::new()
                    .header("Turn changes")
                    .content(selectable_text(patch))
                    .into(),
            );
        }
        for operation in &item.actions {
            let action = Action::Control {
                control: ControlAction::Task {
                    id: item.id.clone(),
                    operation: operation.clone(),
                },
            };
            details.push(
                Button::new()
                    .content(operation.as_str())
                    .is_enabled(self.client.online && !self.client.busy)
                    .on_click(context.callback(move |()| Msg::Action(action.clone())))
                    .into(),
            );
        }
        details.push(
            Button::new()
                .content("Show nearest conversation passage")
                .is_enabled(!self.transcript.displayed.events.is_empty())
                .on_click(context.callback(move |()| Msg::JumpToActivity(sequence)))
                .into(),
        );
        let heading = if item.status.is_empty() {
            item.title.clone()
        } else {
            format!("{} · {}", item.title, item.status)
        };
        Expander::new()
            .header(
                TextBlock::new()
                    .text(heading)
                    .text_wrapping(TextWrapping::Wrap),
            )
            .content(StackPanel::new().spacing(8.0).children(details))
    }

    pub(super) fn conversation_actions(
        &self,
        context: &ViewContext<Self>,
        actions: &mut Vec<View>,
    ) {
        if let Some(turn_id) = self.client.stoppable_turn().cloned() {
            actions.push(
                Button::new()
                    .content("Stop")
                    .automation_id("stop")
                    .is_enabled(self.client.online && !self.client.busy)
                    .on_click(context.callback(move |()| {
                        Msg::Action(Action::StopTurn {
                            turn_id: turn_id.clone(),
                        })
                    }))
                    .into(),
            );
        }
        if self.client.state.queue_paused {
            actions.push(
                Button::new()
                    .content("Resume queue")
                    .is_enabled(self.client.online && !self.client.busy)
                    .on_click(context.callback(|()| Msg::Action(Action::ResumeQueue)))
                    .into(),
            );
        }
        actions.push(
            Button::new()
                .content("Inspector")
                .on_click(context.callback(|()| Msg::Inspect))
                .into(),
        );
        if let Some(menu) = self.chat_menu(context) {
            actions.push(menu);
        }
        if let Some(settings) = self.session_settings(context) {
            actions.push(settings);
        }
        if self.client.state.recovery_sequence.is_some() {
            actions.push(
                Button::new()
                    .content("Review recovery")
                    .element_ref(&self.recovery_focus)
                    .flyout_with(Flyout::rich(
                        StackPanel::new().spacing(8.0).children((
                            TextBlock::new()
                                .text(
                                    "Check the workspace and any external effects before resuming.",
                                )
                                .max_width(330.0)
                                .text_wrapping(TextWrapping::Wrap),
                            Button::new()
                                .content("Mark ready")
                                .on_click(context.callback(|()| Msg::Recovery(true))),
                        )),
                    )),
            );
        }
    }

    fn chat_menu(&self, context: &ViewContext<Self>) -> Option<View> {
        let chat = self.client.selected.as_ref()?;
        let rename = Dialog::Rename(chat.id.clone(), chat.title.clone());
        let delete = Dialog::Delete(chat.id.clone(), chat.title.clone());
        let mut commands = vec![
            Button::new()
                .content("Find in conversation")
                .on_click(context.callback(|()| Msg::Find))
                .into(),
            Button::new()
                .content("Rename…")
                .on_click(context.callback(move |()| Msg::Dialog(rename.clone())))
                .into(),
        ];
        for (label, patch) in [
            (
                if self.client.selected_pinned {
                    "Unpin"
                } else {
                    "Pin"
                },
                ChatPatch {
                    pinned: Some(!self.client.selected_pinned),
                    ..ChatPatch::default()
                },
            ),
            (
                if self.client.selected_archived {
                    "Restore"
                } else {
                    "Archive"
                },
                ChatPatch {
                    archived: Some(!self.client.selected_archived),
                    ..ChatPatch::default()
                },
            ),
        ] {
            let chat = chat.id.clone();
            commands.push(
                Button::new()
                    .content(label)
                    .on_click(context.callback(move |()| {
                        Msg::Dispatch(Intent::Patch(chat.clone(), patch.clone()))
                    }))
                    .into(),
            );
        }
        let state = &self.client.state;
        if state.capabilities.fork && !state.checkpoints.is_empty() {
            let completed = state
                .checkpoints
                .iter()
                .enumerate()
                .map(|(index, sequence)| ForkSource {
                    label: format!("Completed turn {}", index + 1),
                    sequence: *sequence,
                    parts: Vec::new(),
                })
                .collect::<Vec<_>>();
            let prompts = state
                .message_sequences
                .iter()
                .zip(&state.messages)
                .filter(|(_, message)| message.role == agent_chat_protocol::Role::User)
                .filter_map(|(sequence, message)| {
                    let checkpoint = *state
                        .checkpoints
                        .iter()
                        .rev()
                        .find(|check| *check < sequence)?;
                    let parts = state
                        .prompt_parts
                        .get(sequence)
                        .cloned()
                        .unwrap_or_else(|| {
                            vec![PromptPart::Text {
                                text: message.text.clone(),
                            }]
                        });
                    let label = message
                        .text
                        .lines()
                        .next()
                        .unwrap_or_default()
                        .chars()
                        .take(90)
                        .collect();
                    Some(ForkSource {
                        label,
                        sequence: checkpoint,
                        parts,
                    })
                })
                .collect::<Vec<_>>();
            for (label, mode, sources) in [
                ("Branch from checkpoint…", ForkMode::Branch, completed),
                (
                    "Edit and resend on a branch…",
                    ForkMode::Edit,
                    prompts.clone(),
                ),
                ("Regenerate on a branch…", ForkMode::Regenerate, prompts),
            ] {
                if !sources.is_empty() {
                    let dialog = Dialog::Fork {
                        chat: chat.id.clone(),
                        sources,
                        title: chat.title.clone(),
                        mode,
                    };
                    commands.push(
                        Button::new()
                            .content(label)
                            .on_click(context.callback(move |()| Msg::Dialog(dialog.clone())))
                            .into(),
                    );
                }
            }
        }
        let files = state
            .prompt_parts
            .values()
            .flatten()
            .filter_map(|part| match part {
                PromptPart::Attachment { file } => Some(file.clone()),
                _ => None,
            })
            .collect::<Vec<_>>();
        if !files.is_empty() {
            let dialog = Dialog::Preview(chat.id.clone(), files);
            commands.push(
                Button::new()
                    .content("Preview sent attachment…")
                    .on_click(context.callback(move |()| Msg::Dialog(dialog.clone())))
                    .into(),
            );
        }
        commands.push(
            Button::new()
                .content("Delete…")
                .on_click(context.callback(move |()| Msg::Dialog(delete.clone())))
                .into(),
        );
        Some(
            Button::new()
                .content("Conversation")
                .flyout_with(Flyout::rich(
                    StackPanel::new().spacing(8.0).children(commands),
                )),
        )
    }

    fn session_settings(&self, context: &ViewContext<Self>) -> Option<View> {
        let caps = &self.client.state.capabilities;
        let mut commands: Vec<View> = caps
            .options
            .iter()
            .map(|option| {
                let id = option.id.clone();
                let choices = option
                    .choices
                    .iter()
                    .map(|c| c.id.clone())
                    .collect::<Vec<_>>();
                let selected = choices.iter().position(|value| *value == option.value);
                ComboBox::new()
                    .header(option.label.as_str())
                    .items_source(option.choices.iter().map(|choice| choice.label.as_str()))
                    .selected_index(selected)
                    .on_selection_changed(context.callback(move |index: Option<usize>| {
                        index
                            .filter(|index| Some(*index) != selected)
                            .and_then(|index| choices.get(index))
                            .map_or(Msg::HostSelectionUnchanged, |choice| {
                                Msg::Action(Action::Control {
                                    control: ControlAction::SetOption {
                                        id: id.clone(),
                                        value: choice.clone(),
                                    },
                                })
                            })
                    }))
                    .into()
            })
            .collect();
        if caps.compact {
            commands.push(
                Button::new()
                    .content("Compact context")
                    .on_click(context.callback(|()| {
                        Msg::Action(Action::Control {
                            control: ControlAction::Compact,
                        })
                    }))
                    .into(),
            );
        }
        if commands.is_empty() {
            return None;
        }
        Some(Button::new().content("Session").flyout_with(Flyout::rich(
            StackPanel::new().spacing(8.0).children(commands),
        )))
    }

    pub(super) fn queue_view(&self, has_chat: bool, context: &ViewContext<Self>) -> View {
        let queue = &self.client.state.queue;
        if !has_chat || queue.is_empty() {
            return Grid::new().into();
        }
        let rows: Vec<View> = queue
            .iter()
            .map(|entry| {
                let id = entry.id.clone();
                let edit = self
                    .chat_id()
                    .map(|chat| Dialog::EditQueue(chat, entry.id.clone(), entry.parts.clone()));
                let text = entry
                    .parts
                    .iter()
                    .find_map(|part| match part {
                        PromptPart::Text { text } => Some(text.as_str()),
                        _ => None,
                    })
                    .unwrap_or("Attachment");
                StackPanel::new()
                    .spacing(4.0)
                    .children((
                        TextBlock::new()
                            .text(text)
                            .text_wrapping(TextWrapping::Wrap),
                        Button::new()
                            .content("Edit follow-up…")
                            .on_click(context.callback(move |()| {
                                edit.clone()
                                    .map_or(Msg::HostSelectionUnchanged, Msg::Dialog)
                            })),
                        Button::new()
                            .content("Remove follow-up")
                            .on_click(context.callback(move |()| {
                                Msg::Action(Action::RemoveQueued { id: id.clone() })
                            })),
                    ))
                    .into()
            })
            .collect();
        Expander::new()
            .header(if self.client.state.queue_paused {
                "Paused follow-ups"
            } else {
                "Queued follow-ups"
            })
            .content(StackPanel::new().spacing(8.0).children(rows))
            .into()
    }

    pub(super) fn current_attachment_views(&self, context: &ViewContext<Self>) -> Vec<View> {
        self.client
            .draft_parts
            .iter()
            .enumerate()
            .filter_map(|(index, part)| {
                let label = match part {
                    PromptPart::Attachment { file } => format!("Remove {}", file.name),
                    PromptPart::Resource { path } => format!("Remove {path}"),
                    PromptPart::Text { .. } => return None,
                };
                Some(
                    Button::new()
                        .content(label)
                        .on_click(context.callback(move |()| Msg::RemoveAttachment(index)))
                        .into(),
                )
            })
            .collect()
    }
}

fn selectable_text(text: &str) -> TextBlock {
    TextBlock::new()
        .text(text)
        .text_wrapping(TextWrapping::Wrap)
        .is_text_selection_enabled(true)
}

fn setting_value(option: &SessionOption) -> Option<&str> {
    (!option.value.is_empty()).then(|| {
        option
            .choices
            .iter()
            .find(|choice| choice.id == option.value)
            .map_or(option.value.as_str(), |choice| choice.label.as_str())
    })
}

enum Preview {
    Text(String),
    File(PathBuf),
}
