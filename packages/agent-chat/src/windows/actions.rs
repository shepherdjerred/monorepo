use super::{
    dialog::{self, Field, Form},
    id::*,
    native, *,
};
use windows_sys::Win32::UI::Controls::{EM_GETSEL, EM_REPLACESEL, EM_SCROLLCARET, EM_SETSEL};
impl App {
    pub(super) fn command(&mut self, id: u16, code: u16) -> Result<(), String> {
        let code = u32::from(code);
        match id {
            HOST if code == CBN_SELCHANGE => {
                if let Some(i) = self.w.item(HOST, false) {
                    self.dispatch(Intent::SelectHost(i));
                }
            }
            NEW => self.new_chat()?,
            PROJECT => self.open_project()?,
            CONNECT => self.pair(),
            HOSTS => self.manage_hosts(),
            SEARCH if code == EN_CHANGE => self.search(),
            APPLY_SEARCH => {
                self.search();
                self.w.focus(LIST);
            }
            FILTER => self.filters(),
            MORE => self.dispatch(Intent::MoreHistory),
            FOCUS_SEARCH => self.w.focus(SEARCH),
            OPEN_ROW => self.open_row(),
            LIST if code == LBN_SELCHANGE || code == LBN_DBLCLK => self.open_row(),
            INBOX => {
                self.inbox = !self.inbox;
                if self.inbox {
                    self.dispatch(Intent::RefreshAttention);
                }
                self.layout();
                self.w.focus(if self.inbox { INBOX_LIST } else { LIST });
            }
            INBOX_OPEN => self.open_request(),
            INBOX_LIST if code == LBN_DBLCLK => self.open_request(),
            COMPOSE if code == EN_CHANGE => {
                self.save_draft();
                self.request_suggestions();
            }
            SUGGEST => self.complete(),
            SEND | STEER if self.state.online && !self.state.busy && !self.state.retry => {
                self.submit(id == STEER)?
            }
            STOP if matches!(
                self.state.state.status,
                TurnStatus::Running | TurnStatus::Waiting { .. }
            ) =>
            {
                self.act(Action::Stop)
            }
            RESPOND | REPLY_SEND => self.answer(id == REPLY_SEND)?,
            RECOVER => self.recover(),
            INSPECT => {
                self.inspector = !self.inspector;
                self.inbox = false;
                if self.inspector
                    && let Some(chat) = self.chat()
                {
                    self.dispatch(Intent::InspectWorker(chat));
                }
                self.layout();
                self.w.focus(if self.inspector { SECTION } else { COMPOSE });
            }
            SECTION if code == CBN_SELCHANGE => {
                self.section = self.w.item(SECTION, false).unwrap_or(0);
                self.inspected = None;
                self.file_index = 0;
                self.cached.remove(&ITEMS);
            }
            ITEMS if code == CBN_SELCHANGE => {
                self.inspected = self
                    .w
                    .item(ITEMS, false)
                    .and_then(|i| self.inspector_items().get(i).map(|a| a.id.clone()));
                self.file_index = 0;
                self.cached.remove(&FILES);
            }
            FILES if code == CBN_SELCHANGE => {
                self.file_index = self.w.item(FILES, false).unwrap_or(0)
            }
            JUMP => self.jump(),
            TASK => self.task(),
            UPGRADE => self.upgrade(),
            BUILDS => {
                if let Some(w) = &self.state.worker {
                    self.display(
                        "Build Details",
                        &format!(
                            "Worker\r\n{}\r\n\r\nCoordinator\r\n{}\r\n\r\nAvailable\r\n{}",
                            w.worker_build.as_deref().unwrap_or("Unassigned"),
                            w.coordinator_build,
                            w.available_build
                        ),
                    );
                }
            }
            ATTACH | ATTACHMENTS => self.attachments()?,
            PICK_FILE => {
                if let Some(path) = dialog::pick(self.w.hwnd, false)? {
                    self.upload(path);
                }
            }
            PREVIEW_DRAFT => self.preview_draft(),
            SETTINGS => self.settings(),
            TOOLS => self.conversation()?,
            FIND => self.find(),
            DISCLOSE => self.disclose(),
            RETRY => {
                if self.state.retry {
                    self.dispatch(Intent::Retry);
                } else if !self.state.online {
                    self.dispatch(Intent::Reconnect);
                } else {
                    self.state.notice.clear();
                }
            }
            CLOSE => native::close(self.w.hwnd),
            _ => {}
        }
        Ok(())
    }
    fn search(&mut self) {
        self.history_query.query = self.w.text(SEARCH);
        self.dispatch(Intent::Search(self.history_query.clone()));
    }
    fn filters(&mut self) {
        let Some(host) = &self.state.host else {
            return;
        };
        let mut projects = vec!["All projects".to_owned()];
        projects.extend(host.projects.iter().map(|p| p.name.clone()));
        let mut providers = vec!["All agents".to_owned()];
        providers.extend(host.providers.iter().map(|p| p.name.clone()));
        let pick =
            |labels: &[&str], i| Field::Choice(labels.iter().map(ToString::to_string).collect(), i);
        let q = &self.history_query;
        let states = [
            "All states",
            "idle",
            "running",
            "waiting",
            "interrupted",
            "unconfirmed",
        ];
        let fields = vec![
            (
                "Project",
                Field::Choice(
                    projects,
                    host.projects
                        .iter()
                        .position(|p| Some(&p.id) == q.project_id.as_ref())
                        .map_or(0, |i| i + 1),
                ),
            ),
            (
                "Agent",
                Field::Choice(
                    providers,
                    host.providers
                        .iter()
                        .position(|p| Some(&p.id) == q.provider_id.as_ref())
                        .map_or(0, |i| i + 1),
                ),
            ),
            (
                "Show",
                pick(&["Current chats", "Archive"], usize::from(q.archived)),
            ),
            (
                "Pinned",
                pick(&["All", "Pinned only"], usize::from(q.pinned == Some(true))),
            ),
            (
                "Unread",
                pick(&["All", "Unread only"], usize::from(q.unread == Some(true))),
            ),
            (
                "State",
                pick(
                    &states,
                    states
                        .iter()
                        .position(|s| Some(*s) == q.status.as_deref())
                        .unwrap_or(0),
                ),
            ),
        ];
        if let Some(v) = Form::new("Filter Conversations", "Apply", fields).show(self.w.hwnd) {
            self.history_query.project_id = v.index[0]
                .and_then(|i| i.checked_sub(1))
                .and_then(|i| host.projects.get(i))
                .map(|p| p.id.clone());
            self.history_query.provider_id = v.index[1]
                .and_then(|i| i.checked_sub(1))
                .and_then(|i| host.providers.get(i))
                .map(|p| p.id.clone());
            self.history_query.archived = v.index[2] == Some(1);
            self.history_query.pinned = (v.index[3] == Some(1)).then_some(true);
            self.history_query.unread = (v.index[4] == Some(1)).then_some(true);
            self.history_query.status =
                v.index[5].filter(|i| *i > 0).map(|i| states[i].to_string());
            self.search();
        }
    }
    fn open_row(&mut self) {
        if let Some(row) = self
            .w
            .item(LIST, true)
            .and_then(|i| self.history.get(i))
            .cloned()
        {
            self.inbox = false;
            if row.seq != 0 {
                self.pending_read = Some((row.chat.id.clone(), reading::at_event(row.seq)));
            }
            if self.chat().as_ref() != Some(&row.chat.id) {
                self.dispatch(Intent::Select(row.chat.id));
            }
        }
    }
    fn open_request(&mut self) {
        if let Some(row) = self
            .w
            .item(INBOX_LIST, true)
            .and_then(|i| self.inbox_rows.get(i))
            .filter(|r| r.online)
            .cloned()
        {
            self.dispatch(Intent::OpenAttention(row.host, row.chat, row.seq));
        }
    }
    fn submit(&mut self, steer: bool) -> Result<(), String> {
        if matches!(self.state.state.status, TurnStatus::Unconfirmed { .. }) {
            return Err("Review delivery recovery before sending another message.".into());
        }
        let text = self.w.text(COMPOSE);
        let mut parts = self.state.draft_parts.clone();
        if !text.trim().is_empty() {
            parts.insert(0, PromptPart::Text { text });
        }
        if parts.is_empty() {
            return Ok(());
        }
        let active = matches!(
            self.state.state.status,
            TurnStatus::Running | TurnStatus::Waiting { .. }
        );
        let action = if steer {
            if !active || !self.state.state.capabilities.steer {
                return Ok(());
            }
            let turn_id = self
                .state
                .state
                .provider_turn
                .clone()
                .ok_or("The current turn does not support steering.")?;
            Action::Steer { turn_id, parts }
        } else if active {
            Action::Enqueue { parts }
        } else {
            Action::Submit { parts }
        };
        self.act(action);
        Ok(())
    }
    fn answer(&mut self, written: bool) -> Result<(), String> {
        let Some(d) = self.decision.as_ref() else {
            return Ok(());
        };
        let action = if written {
            let text = self.w.text(REPLY);
            d.validate_reply(&text).map_err(|e| e.to_string())?;
            Action::Reply {
                decision_id: d.id.clone(),
                text,
            }
        } else {
            let Some(option) = self.w.item(CHOICES, false).and_then(|i| d.options.get(i)) else {
                return Ok(());
            };
            Action::Answer {
                decision_id: d.id.clone(),
                option_id: option.id.clone(),
            }
        };
        self.act(action);
        Ok(())
    }
    fn recover(&mut self) {
        let Some(chat) = self.chat() else {
            return;
        };
        let Some(seq) = self.state.state.recovery_sequence else {
            return;
        };
        let reason = match &self.state.state.status {
            TurnStatus::Interrupted { reason } | TurnStatus::Unconfirmed { reason } => reason,
            _ => return,
        };
        if self.confirm("Resolve Recovery",&format!("{reason}\r\n\r\nAfter checking the project and any external effects, mark this conversation ready?")){self.dispatch(Intent::ResolveRecovery(chat,seq));}
    }
    fn find(&mut self) {
        if let Some(v) = Form::new(
            "Find in Conversation",
            "Find Next",
            vec![("Find", Field::Text(self.range_query.clone()))],
        )
        .show(self.w.hwnd)
        {
            self.range_query.clone_from(&v.text[0]);
            if !self.transcript.find(&self.w, &self.range_query) {
                self.state.notice = "No matching text in this conversation.".into();
            }
        }
    }
    pub(super) fn request_suggestions(&mut self) {
        if let Some((_, _, token)) = self.composer_token()
            && let Some(query) = token.strip_prefix('@')
            && let Some(chat) = self.chat()
        {
            self.dispatch(Intent::Files(chat, query.into()));
        }
        self.refresh_suggestions();
    }
    pub(super) fn refresh_suggestions(&mut self) {
        let Some((_, _, word)) = self.composer_token() else {
            self.suggestions.clear();
            return;
        };
        self.suggestions = if let Some(q) = word.strip_prefix('@') {
            if q == self.state.file_query {
                self.state.files.clone()
            } else {
                vec![]
            }
        } else if let Some(q) = word.strip_prefix('/') {
            self.state
                .state
                .capabilities
                .commands
                .iter()
                .filter(|c| c.trim_start_matches('/').starts_with(q))
                .cloned()
                .collect()
        } else {
            vec![]
        };
    }
    fn complete(&mut self) {
        let Some(i) = native::palette(&self.w, SUGGEST, &self.suggestions) else {
            return;
        };
        let choice = &self.suggestions[i];
        let Some((start, end, word)) = self.composer_token() else {
            return;
        };
        let reference = word.starts_with('@');
        let replacement = if reference {
            if choice.ends_with('/') {
                format!("@{choice}")
            } else {
                self.state.draft_parts.push(PromptPart::Resource {
                    path: choice.clone(),
                });
                String::new()
            }
        } else {
            format!("/{} ", choice.trim_start_matches('/'))
        };
        self.w.send(COMPOSE, EM_SETSEL, start, end as isize);
        self.w.send(
            COMPOSE,
            EM_REPLACESEL,
            1,
            native::wide(&replacement).as_ptr() as isize,
        );
        self.w.send(COMPOSE, EM_SCROLLCARET, 0, 0);
        self.save_draft();
        self.request_suggestions();
        self.w.focus(COMPOSE);
    }
    fn composer_token(&self) -> Option<(usize, usize, String)> {
        let (mut start, mut end) = (0u32, 0u32);
        self.w.send(
            COMPOSE,
            EM_GETSEL,
            (&raw mut start) as usize,
            (&raw mut end) as isize,
        );
        if start != end {
            return None;
        }
        token_at(&self.w.text(COMPOSE), start as usize)
    }
    fn preview_draft(&mut self) {
        let Some(chat) = self.chat() else {
            return;
        };
        let files = self
            .state
            .draft_parts
            .iter()
            .filter_map(|p| {
                if let PromptPart::Attachment { file } = p {
                    Some(file)
                } else {
                    None
                }
            })
            .collect::<Vec<_>>();
        if files.is_empty() {
            self.state.notice = "There are no attachments in this draft.".into();
            return;
        }
        let i = if files.len() == 1 {
            Some(0)
        } else {
            Form::new(
                "Preview Attachment",
                "Preview",
                vec![(
                    "File",
                    Field::Choice(files.iter().map(|f| f.name.clone()).collect(), 0),
                )],
            )
            .show(self.w.hwnd)
            .and_then(|v| v.index[0])
        };
        if let Some(file) = i.and_then(|i| files.get(i)) {
            self.dispatch(Intent::Preview(chat, (*file).clone()));
        }
    }
    pub(super) fn upload(&mut self, path: PathBuf) {
        if let Some(chat) = self.chat() {
            self.dispatch(Intent::Upload(chat, path));
        }
    }
    fn attachments(&mut self) -> Result<(), String> {
        let Some(chat) = self.chat() else {
            return Ok(());
        };
        let mut labels = vec![
            "Attach a file…".into(),
            "Add workspace reference…".into(),
            "Paste clipboard image".into(),
        ];
        labels.extend(self.state.draft_parts.iter().map(|p| p.label().into()));
        match native::palette(&self.w, ATTACH, &labels) {
            Some(0) => {
                if let Some(path) = dialog::pick(self.w.hwnd, false)? {
                    self.upload(path);
                }
            }
            Some(1) => {
                if let Some(v) = Form::new(
                    "Workspace Reference",
                    "Add",
                    vec![("Project-relative path", Field::Text(String::new()))],
                )
                .show(self.w.hwnd)
                {
                    let p = v.text[0].trim();
                    if p.is_empty()
                        || std::path::Path::new(p)
                            .components()
                            .any(|v| !matches!(v, std::path::Component::Normal(_)))
                    {
                        return Err("Choose a path inside the project.".into());
                    }
                    self.state
                        .draft_parts
                        .push(PromptPart::Resource { path: p.to_owned() });
                    self.save_draft();
                }
            }
            Some(2) => {
                if let Some(bytes) = super::clipboard::pasted_image(self.w.hwnd)? {
                    self.dispatch(Intent::UploadData(chat, "clipboard.png".into(), bytes));
                } else {
                    return Err("No image is on the clipboard.".into());
                }
            }
            Some(i) => {
                let idx = i - 3;
                let p = &self.state.draft_parts[idx];
                let mut actions = vec!["Remove from message".into()];
                if matches!(p, PromptPart::Attachment { .. }) {
                    actions.push("Preview…".into());
                }
                match native::palette(&self.w, ATTACH, &actions) {
                    Some(0) => {
                        self.state.draft_parts.remove(idx);
                        self.save_draft();
                    }
                    Some(1) => {
                        if let PromptPart::Attachment { file } = p {
                            self.dispatch(Intent::Preview(chat, file.clone()));
                        }
                    }
                    _ => {}
                }
            }
            None => {}
        }
        Ok(())
    }
}
fn token_at(text: &str, caret: usize) -> Option<(usize, usize, String)> {
    let text = text.replace("\r\n", "\r");
    let utf16 = text.encode_utf16().collect::<Vec<_>>();
    let before = String::from_utf16(utf16.get(..caret)?).ok()?;
    let after = String::from_utf16(utf16.get(caret..)?).ok()?;
    let prefix = before.rsplit(char::is_whitespace).next()?;
    if !prefix.starts_with(['@', '/']) {
        return None;
    }
    let suffix = after.split(char::is_whitespace).next()?;
    Some((
        caret - prefix.encode_utf16().count(),
        caret + suffix.encode_utf16().count(),
        prefix.to_owned(),
    ))
}
#[cfg(test)]
mod tests {
    #[test]
    fn completion_in_the_middle_preserves_utf16_ranges() {
        let text = "🦀\r\nopen @src/main now";
        assert_eq!(super::token_at(text, 12), Some((8, 17, "@src".into())));
    }
}
