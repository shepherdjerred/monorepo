use super::{
    dialog::{Field, Form},
    id::*,
    native, *,
};
impl App {
    pub(super) fn disclose(&mut self) {
        let Some(seq) = self.transcript.selected(&self.w) else {
            return;
        };
        let Some(i) = self
            .state
            .state
            .activity_sequences
            .iter()
            .position(|s| *s == seq)
        else {
            return;
        };
        let item = &self.state.state.activity[i];
        if matches!(
            item.kind,
            ActivityKind::Agent | ActivityKind::Plan | ActivityKind::Command
        ) {
            self.section = match item.kind {
                ActivityKind::Agent => 1,
                ActivityKind::Plan => 2,
                _ => 0,
            };
            self.inspected = Some(item.id.clone());
            self.file_index = 0;
            self.cached.remove(&ITEMS);
            self.cached.remove(&FILES);
            self.w.send(SECTION, CB_SETCURSEL, self.section, 0);
            self.inspector = true;
            if let Some(id) = self.chat() {
                self.dispatch(Intent::InspectWorker(id));
            }
            self.layout();
            self.w.focus(DETAIL);
        } else {
            self.transcript.toggle(seq);
        }
    }
    pub(super) fn inspector_items(&self) -> Vec<&ActivityItem> {
        self.state
            .state
            .activity
            .iter()
            .filter(|a| match self.section {
                1 => a.kind == ActivityKind::Agent,
                2 => a.kind == ActivityKind::Plan,
                3 => !a.patches.is_empty() || a.turn_patch.is_some(),
                _ => a.kind != ActivityKind::Mcp,
            })
            .collect()
    }
    pub(super) fn render_inspector(&mut self) {
        let items = self.inspector_items();
        let idx = items
            .iter()
            .position(|i| Some(&i.id) == self.inspected.as_ref())
            .unwrap_or(0);
        let labels = items
            .iter()
            .map(|i| {
                if i.status.is_empty() {
                    i.title.clone()
                } else {
                    format!("{} · {}", i.title, i.status)
                }
            })
            .collect();
        let item = items.get(idx).map(|i| (*i).clone());
        self.select_items(ITEMS, false, labels, item.as_ref().map(|_| idx));
        let mut files = vec![];
        let mut body = "No activity in this section.".to_string();
        if let Some(a) = item.as_ref() {
            self.inspected = Some(a.id.clone());
            body = format!("{}\r\n{}\r\n\r\n{}", a.title, a.status, a.body);
            files.extend(a.patches.iter().cloned());
            if a.turn_patch.is_some()
                && let Some(turn) = a
                    .turn_id
                    .as_ref()
                    .and_then(|t| self.state.state.turn_patches.get(t))
            {
                files.extend(patches::split(turn).into_iter().map(|mut f| {
                    f.path = format!("Turn · {}", f.path);
                    f
                }));
            }
            if let Some(f) = self.file_index.checked_sub(1).and_then(|i| files.get(i)) {
                body.clone_from(&f.patch);
            }
        }
        let labels = if files.is_empty() {
            Vec::new()
        } else {
            std::iter::once("Activity details".into())
                .chain(files.iter().map(|f| f.path.clone()))
                .collect()
        };
        self.select_items(FILES, false, labels, Some(self.file_index));
        self.w.set(DETAIL, &body);
        self.w.enable(JUMP, item.is_some());
        self.w.enable(
            TASK,
            item.is_some_and(|i| !i.actions.is_empty()) && self.state.online && !self.state.busy,
        );
        let worker = self.state.worker.as_ref().map(|s| {
            format!(
                "{}  ·  {}\r\nWorker {}  ·  Coordinator {}",
                if self.state.online {
                    "Connected"
                } else {
                    "Offline"
                },
                if s.running {
                    "Worker online"
                } else if s.worker_build.is_some() {
                    "Worker unavailable"
                } else {
                    "Waiting for worker"
                },
                short_build(
                    s.worker_build.as_deref().unwrap_or("unassigned"),
                    &[&s.coordinator_build, &s.available_build]
                ),
                short_build(
                    &s.coordinator_build,
                    &[s.worker_build.as_deref().unwrap_or(""), &s.available_build]
                )
            )
        });
        self.w.set(
            WORKER,
            worker
                .as_deref()
                .or(self.state.worker_error.as_deref())
                .unwrap_or("Worker status unavailable."),
        );
        self.w.enable(BUILDS, self.state.worker.is_some());
    }
    pub(super) fn jump(&mut self) {
        if let Some(seq) = self
            .state
            .state
            .activity
            .iter()
            .position(|i| Some(&i.id) == self.inspected.as_ref())
            .and_then(|i| self.state.state.activity_sequences.get(i))
        {
            if self.w.size().0 < 960 {
                self.inspector = false;
                self.layout();
            }
            self.transcript.restore(&self.w, &reading::at_event(*seq));
            self.w.focus(TRANSCRIPT);
        }
    }
    pub(super) fn task(&mut self) {
        if let Some(item) = self
            .inspector_items()
            .into_iter()
            .find(|i| Some(&i.id) == self.inspected.as_ref())
            && let Some(i) = native::palette(&self.w, TASK, &item.actions)
        {
            self.act(Action::Control {
                control: ControlAction::Task {
                    id: item.id.clone(),
                    operation: item.actions[i].clone(),
                },
            });
        }
    }
    pub(super) fn upgrade(&mut self) {
        if let Some(chat) = self.chat()
            && let Some(w) = self
                .state
                .worker
                .as_ref()
                .filter(|w| w.can_upgrade && w.upgrade_available)
            && let Some(build) = w.worker_build.clone()
            && self.confirm(
                "Upgrade Conversation Worker",
                &format!(
                    "Upgrade this idle worker from {build} to {}?",
                    w.available_build
                ),
            )
        {
            self.dispatch(Intent::UpgradeWorker(
                chat,
                UpgradeWorker {
                    expected_build: build,
                },
            ));
        }
    }
    pub(super) fn settings(&mut self) {
        let caps = &self.state.state.capabilities;
        let mut labels = caps
            .options
            .iter()
            .map(|o| {
                let value = o
                    .choices
                    .iter()
                    .find(|v| v.id == o.value)
                    .map_or(o.value.as_str(), |v| v.label.as_str());
                format!("{} · {value}…", o.label)
            })
            .collect::<Vec<_>>();
        if caps.compact {
            labels.push("Compact context…".into());
        }
        if labels.is_empty() {
            self.state.notice = "This agent has no negotiated session settings yet.".into();
            return;
        }
        if let Some(i) = native::palette(&self.w, SETTINGS, &labels) {
            if let Some(o) = caps.options.get(i) {
                let field = Field::Choice(
                    o.choices.iter().map(|c| c.label.clone()).collect(),
                    o.choices.iter().position(|c| c.id == o.value).unwrap_or(0),
                );
                if let Some(v) =
                    Form::new("Session Setting", "Apply", vec![(&o.label, field)]).show(self.w.hwnd)
                    && let Some(c) = v.index[0].and_then(|i| o.choices.get(i))
                {
                    self.act(Action::Control {
                        control: ControlAction::SetOption {
                            id: o.id.clone(),
                            value: c.id.clone(),
                        },
                    });
                }
            } else if caps.compact
                && self.confirm(
                    "Compact Context",
                    "Ask the provider to compact this conversation?",
                )
            {
                self.act(Action::Control {
                    control: ControlAction::Compact,
                });
            }
        }
    }
    pub(super) fn conversation(&mut self) -> Result<(), String> {
        let Some(chat) = self.state.selected.clone() else {
            return Ok(());
        };
        let mut choices = vec![
            ("Find in conversation…", 0),
            ("Rename…", 1),
            (
                if self.state.selected_pinned {
                    "Unpin"
                } else {
                    "Pin"
                },
                2,
            ),
            (
                if self.state.selected_archived {
                    "Unarchive"
                } else {
                    "Archive"
                },
                3,
            ),
            ("Delete…", 4),
        ];
        let state = &self.state.state;
        if !state.queue.is_empty() {
            choices.push(("Queued messages…", 5));
        }
        if state.queue_paused {
            choices.push(("Resume queue", 11));
        }
        if state.capabilities.fork && !state.checkpoints.is_empty() {
            choices.extend([
                ("Branch from checkpoint…", 6),
                ("Edit and resend on a branch…", 7),
                ("Regenerate on a branch…", 8),
            ]);
        }
        if state
            .prompt_parts
            .values()
            .flatten()
            .any(|p| matches!(p, PromptPart::Attachment { .. }))
        {
            choices.push(("Preview sent attachment…", 9));
        }
        if !state.activity.is_empty() {
            choices.push(("Inspect selected activity", 10));
        }
        let labels = choices.iter().map(|c| c.0.into()).collect::<Vec<_>>();
        if let Some(i) = native::palette(&self.w, TOOLS, &labels) {
            let id = chat.id;
            match choices[i].1 {
                0 => {
                    self.command(FIND, 0)?;
                }
                1 => {
                    if let Some(v) = Form::new(
                        "Rename Conversation",
                        "Rename",
                        vec![("Title", Field::Text(chat.title))],
                    )
                    .show(self.w.hwnd)
                        && !v.text[0].trim().is_empty()
                    {
                        self.dispatch(Intent::Patch(
                            id,
                            ChatPatch {
                                title: Some(v.text[0].trim().into()),
                                ..Default::default()
                            },
                        ));
                    }
                }
                2 => self.dispatch(Intent::Patch(
                    id,
                    ChatPatch {
                        pinned: Some(!self.state.selected_pinned),
                        ..Default::default()
                    },
                )),
                3 => self.dispatch(Intent::Patch(
                    id,
                    ChatPatch {
                        archived: Some(!self.state.selected_archived),
                        ..Default::default()
                    },
                )),
                4 => {
                    if self.confirm(
                        "Delete Conversation",
                        &format!("Permanently delete “{}” and its transcript?", chat.title),
                    ) {
                        self.dispatch(Intent::Delete(id));
                    }
                }
                5 => self.queue(),
                n @ 6..=8 => self.branch(id, &chat.title, n),
                9 => {
                    let files = state
                        .prompt_parts
                        .values()
                        .flatten()
                        .filter_map(|p| {
                            if let PromptPart::Attachment { file } = p {
                                Some(file)
                            } else {
                                None
                            }
                        })
                        .collect::<Vec<_>>();
                    if let Some(v) = Form::new(
                        "Sent Attachments",
                        "Preview",
                        vec![(
                            "File",
                            Field::Choice(files.iter().map(|f| f.name.clone()).collect(), 0),
                        )],
                    )
                    .show(self.w.hwnd)
                        && let Some(f) = v.index[0].and_then(|i| files.get(i))
                    {
                        self.dispatch(Intent::Preview(id, (*f).clone()));
                    }
                }
                10 => {
                    let seq = self.transcript.selected(&self.w);
                    self.inspected = state
                        .activity_sequences
                        .iter()
                        .position(|s| Some(*s) == seq)
                        .and_then(|i| state.activity.get(i))
                        .map(|a| a.id.clone());
                    self.section = 0;
                    self.w.send(SECTION, CB_SETCURSEL, 0, 0);
                    self.cached.remove(&ITEMS);
                    self.inspector = true;
                    self.dispatch(Intent::InspectWorker(id));
                }
                11 => self.act(Action::ResumeQueue),
                _ => {}
            }
        }
        Ok(())
    }
    fn queue(&mut self) {
        let entries = &self.state.state.queue;
        let choices = entries
            .iter()
            .map(|q| {
                q.parts
                    .iter()
                    .map(PromptPart::label)
                    .collect::<Vec<_>>()
                    .join(" ")
            })
            .collect::<Vec<_>>();
        let Some(v) = Form::new(
            "Queued Messages",
            "Open",
            vec![("Message", Field::Choice(choices, 0))],
        )
        .show(self.w.hwnd) else {
            return;
        };
        let Some(q) = v.index[0].and_then(|i| entries.get(i)) else {
            return;
        };
        let mut ops = vec!["Remove queued message".into()];
        if !q.id.starts_with("agent-batch:") {
            ops.push("Edit queued message…".into());
        }
        match native::palette(&self.w, TOOLS, &ops) {
            Some(0) => self.act(Action::RemoveQueued { id: q.id.clone() }),
            Some(1) => {
                if let Some(parts) = self.edit_parts("Edit Queued Message", &q.parts) {
                    self.act(Action::EditQueued {
                        id: q.id.clone(),
                        parts,
                    });
                }
            }
            _ => {}
        }
    }
    fn edit_parts(&self, title: &str, parts: &[PromptPart]) -> Option<Vec<PromptPart>> {
        let initial = parts
            .iter()
            .filter_map(|p| {
                if let PromptPart::Text { text } = p {
                    Some(text.as_str())
                } else {
                    None
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
        let v = Form::new(
            title,
            "Submit",
            vec![("Message", Field::Multiline(initial))],
        )
        .show(self.w.hwnd)?;
        let mut edited = parts
            .iter()
            .filter(|p| !matches!(p, PromptPart::Text { .. }))
            .cloned()
            .collect::<Vec<_>>();
        if !v.text[0].trim().is_empty() {
            edited.insert(
                0,
                PromptPart::Text {
                    text: v.text[0].clone(),
                },
            );
        }
        (!edited.is_empty()).then_some(edited)
    }
    fn branch(&mut self, id: ChatId, title: &str, op: i32) {
        let s = &self.state.state;
        let selected = self.transcript.selected(&self.w).unwrap_or(u64::MAX);
        let prompts = s
            .message_sequences
            .iter()
            .copied()
            .zip(&s.messages)
            .filter(|(seq, m)| m.role == Role::User && s.checkpoints.iter().any(|c| c < seq))
            .collect::<Vec<_>>();
        let (labels, index) = if op == 6 {
            (
                s.checkpoints
                    .iter()
                    .map(|s| format!("Completed turn · Event {s}"))
                    .collect(),
                s.checkpoints
                    .iter()
                    .rposition(|x| *x <= selected)
                    .unwrap_or(0),
            )
        } else {
            (
                prompts
                    .iter()
                    .map(|(seq, m)| {
                        format!("{seq} · {}", m.text.lines().next().unwrap_or_default())
                    })
                    .collect::<Vec<_>>(),
                prompts
                    .iter()
                    .rposition(|(q, _)| *q <= selected)
                    .unwrap_or(0),
            )
        };
        if labels.is_empty() {
            self.state.notice = "No prompt has a preceding provider checkpoint.".into();
            return;
        }
        let Some(v) = Form::new(
            "Branch Conversation",
            "Continue",
            vec![
                ("Source", Field::Choice(labels, index)),
                ("Branch title", Field::Text(format!("{title} (branch)"))),
            ],
        )
        .show(self.w.hwnd) else {
            return;
        };
        let Some(i) = v.index[0] else {
            return;
        };
        let (sequence, parts) = if op == 6 {
            (s.checkpoints[i], None)
        } else {
            let (seq, msg) = prompts[i];
            let Some(check) = s.checkpoints.iter().rev().find(|c| **c < seq) else {
                return;
            };
            let original = s.prompt_parts.get(&seq).cloned().unwrap_or_else(|| {
                vec![PromptPart::Text {
                    text: msg.text.clone(),
                }]
            });
            let parts = if op == 7 {
                let Some(parts) = self.edit_parts("Edit and Resend", &original) else {
                    return;
                };
                parts
            } else {
                original
            };
            (*check, Some(parts))
        };
        let fork = ForkChat {
            command_id: CommandId::new(),
            title: v.text[1].clone(),
            sequence,
        };
        self.dispatch(if let Some(parts) = parts {
            Intent::ForkAndSend(id, fork, parts)
        } else {
            Intent::Fork(id, fork)
        });
    }
}
fn short_build<'a>(build: &'a str, others: &[&str]) -> &'a str {
    if build.len() < 16 || !build.bytes().all(|c| c.is_ascii_hexdigit()) {
        return build;
    }
    let n = (10..build.len())
        .find(|n| {
            others
                .iter()
                .all(|o| *o == build || !o.starts_with(&build[..*n]))
        })
        .unwrap_or(build.len());
    &build[..n]
}
