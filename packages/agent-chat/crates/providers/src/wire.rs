use std::{
    collections::{HashMap, VecDeque},
    path::Path,
};

use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::{Choice, Command, Event, Protocol};

pub(super) enum Effect {
    Send(Value),
    Emit(Event),
    Select {
        form_id: String,
        action: crate::questions::Answer,
    },
    Rpc {
        method: &'static str,
        params: Value,
    },
}

pub(super) type Menu = Vec<(Choice, Vec<Effect>)>;

#[derive(Clone, PartialEq)]
pub(super) enum NativeRequest {
    Rpc(Value),
    MuseApproval(String),
    MuseInput(String),
}

struct Interaction {
    kind: agent_chat_core::RequestKind,
    native: NativeRequest,
    title: String,
    options: Menu,
    text_form: Option<(String, Option<u32>)>,
}

pub(super) struct Wire {
    pub(super) rich: crate::rich::Rich,
    pub(super) protocol: Protocol,
    pub(super) provider: String,
    pub(super) cwd: String,
    pub(super) resume: Option<String>,
    pub(super) session: String,
    pub(super) turn: Option<String>,
    pub(super) ready: bool,
    pub(super) active: bool,
    counter: u64,
    pending: HashMap<u64, &'static str>,
    interaction: Option<(String, Interaction)>,
    queued: VecDeque<Interaction>,
    pub(super) assistant_items: HashMap<String, String>,
    pub(super) claude_deltas: bool,
    pub(super) waiting_cancel: bool,
    pub(super) model: Option<String>,
    pub(super) mode: Option<String>,
    pub(super) models: Vec<String>,
    pub(super) modes: Vec<String>,
    pub(super) forms: HashMap<String, crate::questions::Form>,
}

pub(super) fn string<'a>(value: &'a Value, field: &str) -> Result<&'a str> {
    value[field]
        .as_str()
        .with_context(|| format!("provider omitted string {field}"))
}

pub(super) fn send(value: Value) -> Effect {
    Effect::Send(value)
}
pub(super) fn text(value: &str) -> Effect {
    Effect::Emit(Event::Text { text: value.into() })
}

impl Wire {
    pub(super) fn new(
        protocol: Protocol,
        provider: &str,
        cwd: &Path,
        resume: Option<&str>,
        claude_id: String,
    ) -> Self {
        Self {
            rich: Default::default(),
            protocol,
            provider: provider.into(),
            cwd: cwd.to_string_lossy().into_owned(),
            resume: resume.map(str::to_owned),
            session: if protocol == Protocol::Claude {
                claude_id
            } else {
                String::new()
            },
            turn: None,
            ready: false,
            active: false,
            counter: 0,
            pending: HashMap::new(),
            interaction: None,
            queued: VecDeque::new(),
            assistant_items: HashMap::new(),
            claude_deltas: false,
            waiting_cancel: false,
            forms: HashMap::new(),
            model: None,
            mode: None,
            models: vec![],
            modes: vec![],
        }
    }

    pub(super) fn rpc(&mut self, method: &'static str, params: Value) -> Effect {
        self.counter += 1;
        self.pending.insert(self.counter, method);
        let mut frame = json!({"id":self.counter, "method":method, "params":params});
        if self.protocol != Protocol::Codex {
            frame["jsonrpc"] = json!("2.0");
        }
        send(frame)
    }

    pub(super) fn response(&self, id: &Value, result: Value) -> Effect {
        let mut frame = json!({"id":id, "result":result});
        if self.protocol != Protocol::Codex {
            frame["jsonrpc"] = json!("2.0");
        }
        send(frame)
    }

    pub(super) fn unsupported(&self, id: &Value, method: &str) -> Effect {
        let mut frame = json!({"id":id,"error":{"code":-32601,"message":format!("Unsupported client method: {method}")}});
        if self.protocol != Protocol::Codex {
            frame["jsonrpc"] = json!("2.0");
        }
        send(frame)
    }

    pub(super) fn initialize(&mut self) -> Vec<Effect> {
        // ACP negotiates this per agent in its initialize response.
        self.rich.caps.resumable = self.protocol != Protocol::Acp;
        let info = json!({"name":"agent_chat","version":env!("CARGO_PKG_VERSION")});
        let effect = match self.protocol {
            Protocol::Claude => self.claude_initialize(),
            Protocol::Acp => self.rpc(
                "initialize",
                json!({"protocolVersion":1,"clientCapabilities":{"session":{"compaction":{},"configOptions":{"boolean":{}}},"subagents":{}},"clientInfo":info}),
            ),
            Protocol::Codex => self.rpc("initialize", json!({"clientInfo":info,"capabilities":{"experimentalApi":true}})),
            Protocol::Muse => self.rpc("initialize", json!({"clientInfo":info})),
        };
        vec![effect]
    }

    pub(super) fn mark_ready(&mut self, id: &str) -> Vec<Effect> {
        self.session = id.to_owned();
        self.ready = true;
        vec![Effect::Emit(Event::Ready {
            session_id: id.to_owned(),
        })]
    }

    pub(super) fn finish(&mut self, error: Option<String>) -> Vec<Effect> {
        self.active = false;
        self.waiting_cancel = false;
        self.turn = None;
        self.interaction = None;
        self.queued.clear();
        self.forms.clear();
        self.rich.acp_permissions.clear();
        self.assistant_items.clear();
        self.claude_deltas = false;
        vec![Effect::Emit(match error {
            Some(message) => Event::Error { message },
            None => Event::Done,
        })]
    }

    pub(super) fn offer(
        &mut self,
        native: NativeRequest,
        kind: agent_chat_core::RequestKind,
        title: String,
        options: Menu,
        text_form: Option<(String, Option<u32>)>,
    ) -> Result<Vec<Effect>> {
        ensure!(!options.is_empty(), "provider sent an empty choice list");
        self.queued.push_back(Interaction {
            native,
            kind,
            title,
            options,
            text_form,
        });
        Ok(self.present_next())
    }

    fn present_next(&mut self) -> Vec<Effect> {
        if self.interaction.is_some() {
            return vec![];
        }
        let Some(item) = self.queued.pop_front() else {
            return vec![];
        };
        let request_id = Uuid::new_v4().to_string();
        let event = Event::Request {
            kind: item.kind,
            request_id: request_id.clone(),
            title: item.title.clone(),
            options: item.options.iter().map(|(c, _)| c.clone()).collect(),
            accepts_text: item.text_form.is_some(),
            max_reply_chars: item.text_form.as_ref().and_then(|(_, limit)| *limit),
        };
        self.interaction = Some((request_id, item));
        vec![Effect::Emit(event)]
    }

    pub(super) fn withdraw(&mut self, native: &NativeRequest) -> Vec<Effect> {
        self.queued.retain(|item| &item.native != native);
        self.forms.retain(|_, form| &form.native() != native);
        if self
            .interaction
            .as_ref()
            .is_none_or(|(_, item)| &item.native != native)
        {
            return vec![];
        }
        let Some((request_id, _)) = self.interaction.take() else {
            return vec![];
        };
        let mut effects = vec![Effect::Emit(Event::RequestWithdrawn { request_id })];
        effects.extend(self.present_next());
        effects
    }

    fn interaction(&self, id: &str) -> Result<&Interaction> {
        self.interaction
            .as_ref()
            .filter(|(key, _)| key == id)
            .map(|(_, item)| item)
            .context("expired provider request")
    }

    pub(super) fn command(&mut self, command: Command) -> Result<Vec<Effect>> {
        match command {
            Command::Input { parts } => self.input(&parts),
            Command::Steer {
                id,
                expected_turn,
                parts,
            } => self.steer(id, &expected_turn, &parts),
            Command::Control { id, action } => self.control(id, action),
            Command::Close => Ok(vec![]),
            Command::Reply { request_id, text } => {
                let (form, limit) = self
                    .interaction(&request_id)?
                    .text_form
                    .as_ref()
                    .context("this provider request does not accept text")?;
                ensure!(!text.trim().is_empty(), "answer must not be blank");
                if let Some(limit) = limit {
                    ensure!(
                        text.chars().count() <= *limit as usize,
                        "answer must contain at most {limit} characters"
                    );
                }
                let form = form.clone();
                self.interaction = None;
                let mut response = self.answer(&form, crate::questions::Answer::Text(text))?;
                response.extend(self.present_next());
                Ok(response)
            }
            Command::Decide {
                request_id,
                option_id,
            } => {
                let options = &self.interaction(&request_id)?.options;
                let index = options
                    .iter()
                    .position(|(c, _)| c.id == option_id)
                    .context("unknown provider option")?;
                let (_, mut item) = self
                    .interaction
                    .take()
                    .context("expired provider request")?;
                if let NativeRequest::Rpc(id) = &item.native {
                    self.rich.acp_permissions.remove(&id.to_string());
                }
                let mut response = Vec::new();
                for effect in item.options.swap_remove(index).1 {
                    match effect {
                        Effect::Select { form_id, action } => {
                            response.extend(self.answer(&form_id, action)?)
                        }
                        Effect::Rpc { method, params } => response.push(self.rpc(method, params)),
                        other => response.push(other),
                    }
                }
                response.extend(self.present_next());
                Ok(response)
            }
            Command::Prompt { text } => self.input(&[crate::Input::Text { text }]),
            Command::Cancel if !self.active => Ok(vec![]),
            Command::Cancel => Ok(match self.protocol {
                Protocol::Acp => self.acp_cancel(&self.session.clone()),
                Protocol::Muse => vec![self.rpc(
                    "turn/interrupt",
                    json!({"commandId":Uuid::now_v7(),"sessionId":self.session}),
                )],
                Protocol::Codex => {
                    if let Some(turn) = self.turn.clone() {
                        vec![self.rpc(
                            "turn/interrupt",
                            json!({"threadId":self.session,"turnId":turn}),
                        )]
                    } else {
                        self.waiting_cancel = true;
                        vec![]
                    }
                }
                Protocol::Claude => vec![send(
                    json!({"type":"control_request","request_id":Uuid::new_v4(),"request":{"subtype":"interrupt"}}),
                )],
            }),
        }
    }

    pub(super) fn frame(&mut self, frame: Value) -> Result<Vec<Effect>> {
        let mut effects = self.handle_frame(frame)?;
        if self.protocol == Protocol::Codex
            && self.rich.codex_discovering
            && self.pending.is_empty()
        {
            self.rich.codex_discovering = false;
            self.rich.codex_requested_mode = None;
            effects.extend(self.mark_ready(&self.session.clone()));
        }
        Ok(effects)
    }

    fn handle_frame(&mut self, frame: Value) -> Result<Vec<Effect>> {
        if self.protocol == Protocol::Claude {
            return self.claude_frame(&frame);
        }
        if let Some(method) = frame["method"].as_str() {
            let id = frame.get("id");
            let p = &frame["params"];
            return match self.protocol {
                Protocol::Acp => self.acp_event(method, p, id),
                Protocol::Codex => self.codex_event(method, p, id),
                Protocol::Muse => self.muse_event(method, p, id),
                Protocol::Claude => unreachable!(),
            };
        }
        let id = frame["id"].as_u64().with_context(|| {
            if let Some(error) = frame.get("error") {
                return format!(
                    "{} returned an uncorrelated protocol error ({}): {}",
                    self.provider,
                    error["code"],
                    error["message"].as_str().unwrap_or("unknown error")
                );
            }
            let fields = frame
                .as_object()
                .map(|o| {
                    o.keys()
                        .take(16)
                        .map(String::as_str)
                        .collect::<Vec<_>>()
                        .join(", ")
                })
                .unwrap_or_default();
            format!(
                "{} returned a frame without a method or integer ID (fields: {fields})",
                self.provider
            )
        })?;
        let Some(method) = self.pending.remove(&id) else {
            bail!("unexpected provider reply ID");
        };
        if let Some((control, action)) = self.rich.controls.remove(&id.to_string()) {
            let steer_target = self.rich.steers.remove(&control);
            if let Some(error) = frame.get("error") {
                if matches!(action, Some(agent_chat_core::ControlAction::Compact)) {
                    self.active = false;
                    self.rich.compact_id = None;
                    self.rich.compact_completed = None;
                }
                if matches!(action, Some(agent_chat_core::ControlAction::InspectMcp)) {
                    self.rich.mcp_paging = false;
                }
                return Ok(vec![crate::rich::outcome(
                    control,
                    Some(
                        error["message"]
                            .as_str()
                            .unwrap_or("provider rejected control")
                            .into(),
                    ),
                )]);
            }
            let result = frame
                .get("result")
                .context("provider control omitted result")?;
            if let Some(expected) = steer_target {
                ensure!(
                    result["turnId"] == expected,
                    "provider did not confirm steering the expected turn"
                );
            }
            if matches!(action, Some(agent_chat_core::ControlAction::Compact))
                && self.rich.compact_id.as_ref() == Some(&control)
            {
                return Ok(self.compact_event((result["status"] == "noop").then_some(None)));
            }
            let mut effects = match self.protocol {
                Protocol::Acp => self.acp_control_result(&action, result)?,
                Protocol::Codex => self.codex_control_result(&control, &action, result)?,
                _ => vec![],
            };
            if !self.rich.controls.values().any(|(id, _)| *id == control) {
                effects.push(crate::rich::outcome(control, None));
            }
            return Ok(effects);
        }
        if let Some(error) = frame.get("error") {
            let message = format!(
                "{} {method}: {}",
                self.provider,
                error["message"]
                    .as_str()
                    .unwrap_or("provider request failed")
            );
            if matches!(method, "configRequirements/read" | "permissionProfile/list")
                || (method == "thread/settings/update" && self.rich.codex_requested_mode.is_none())
            {
                // A capability probe on an older server must not end an active conversation.
                return Ok(vec![self.snapshot()]);
            }
            if method == "thread/backgroundTerminals/list" {
                self.rich.codex_terminal_query = false;
                if error["code"] == -32601 {
                    self.rich.codex_terminal_unsupported = true;
                }
                return Ok(vec![]);
            }
            // Model discovery is advisory. A denied catalog cannot change a live turn's status.
            if matches!(method, "model/list" | "collaborationMode/list") {
                if method == "collaborationMode/list" && self.rich.codex_requested_mode.is_some() {
                    bail!("{message}");
                }
                let mut events = vec![self.capabilities_legacy()];
                if self.protocol == Protocol::Muse && !self.ready {
                    events.extend(self.mark_ready(&self.session.clone()));
                }
                return Ok(events);
            }
            if matches!(
                method,
                "approval/decide" | "userInput/answer" | "userInput/cancel" | "turn/interrupt"
            ) {
                let command = if method == "turn/interrupt" {
                    crate::CommandKind::Cancel
                } else {
                    crate::CommandKind::Decide
                };
                return Ok(vec![Effect::Emit(Event::CommandRejected {
                    command,
                    message,
                })]);
            }
            if self.ready {
                return Ok(self.finish(Some(message)));
            }
            bail!(message);
        }
        let result = frame
            .get("result")
            .context("provider reply omitted result")?;
        match self.protocol {
            Protocol::Acp => self.acp_result(method, result),
            Protocol::Codex => self.codex_result(method, result),
            Protocol::Muse => self.muse_result(method, result),
            Protocol::Claude => unreachable!(),
        }
    }
}
