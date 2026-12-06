use std::{
    collections::{HashMap, HashSet},
    io::Read,
    path::Path,
};

use agent_chat_core::{
    ActivityItem, ActivityKind, ChatEvent, ControlAction, DecisionOption, SessionCapabilities,
    SessionOption,
};
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::{
    Command, Event, Input, Protocol,
    wire::{Effect, Wire, send},
};

/// Local bookkeeping is scoped to one supervised agent process.
#[derive(Default)]
pub(super) struct Rich {
    pub caps: SessionCapabilities,
    pub items: HashMap<String, ActivityItem>,
    pub fork_turn: Option<String>,
    pub controls: HashMap<String, (String, Option<ControlAction>)>,
    pub steers: HashMap<String, String>,
    pub acp_config: Value,
    pub acp_prompt: Value,
    pub acp_early: Vec<(String, Value)>,
    pub native_models: Vec<Value>,
    pub effort: Option<String>,
    pub turn_key: String,
    pub acp_children: HashMap<String, String>,
    pub cursor_todos: HashMap<String, Vec<Value>>,
    pub acp_tools: HashMap<String, HashMap<&'static str, String>>,
    pub acp_loading: bool,
    pub acp_permissions: HashMap<String, (Value, String)>,
    pub task_keys: HashMap<String, String>,
    pub native_modes: Vec<DecisionOption>,
    pub codex_settings: bool,
    pub codex_discovering: bool,
    pub codex_requested_mode: Option<String>,
    pub codex_policy: Value,
    pub codex_requirements: Option<Value>,
    pub codex_profiles: Vec<DecisionOption>,
    pub codex_terminal_query: bool,
    pub codex_terminal_unsupported: bool,
    pub codex_terminal_page: HashSet<String>,
    pub codex_terminals: HashSet<String>,
    pub claude_cli_modes: Vec<String>,
    pub mcp_rows: Vec<String>,
    pub mcp_paging: bool,
    pub claude_compact: Option<String>,
    pub claude_task_runs: HashMap<String, String>,
    pub claude_background: HashSet<String>,
    pub compact_id: Option<String>,
    pub compact_completed: Option<Option<String>>,
}

pub(super) fn rich(event: ChatEvent) -> Effect {
    Effect::Emit(Event::Rich { event })
}

pub(super) fn choice(id: &str, label: &str) -> DecisionOption {
    DecisionOption {
        id: id.into(),
        label: label.into(),
    }
}

pub(super) fn option(
    id: &str,
    label: &str,
    value: &str,
    choices: Vec<DecisionOption>,
) -> SessionOption {
    SessionOption {
        category: match id {
            "model" | "mode" | "permissions" => Some(id),
            "effort" => Some("thought_level"),
            "approvalPolicy" | "approvalsReviewer" => Some("approval"),
            "sandboxPolicy" => Some("sandbox"),
            _ => None,
        }
        .map(str::to_owned),
        id: id.into(),
        label: label.into(),
        value: value.into(),
        choices,
    }
}

pub(super) fn outcome(id: String, error: Option<String>) -> Effect {
    Effect::Emit(Event::ControlResult { id, error })
}

pub(super) fn bounded(s: &str) -> String {
    const LIMIT: usize = 32 * 1024;
    if s.len() <= LIMIT {
        return s.into();
    }
    let mut end = LIMIT;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n[output truncated]", &s[..end])
}

pub(super) fn display(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => bounded(s),
        _ => bounded(&v.to_string()),
    }
}

/// ACP and Claude sometimes provide before/after text without line numbers.
/// Show the exact excerpt instead of inventing unified-diff locations.
pub(super) fn edit_excerpt(path: &str, before: &str, after: &str) -> agent_chat_core::FilePatch {
    use std::fmt::Write as _;
    let mut patch = String::new();
    for (prefix, text) in [('-', before), ('+', after)] {
        for line in text.lines() {
            let _ = writeln!(patch, "{prefix}{line}");
            if patch.len() > 32 * 1024 {
                break;
            }
        }
    }
    agent_chat_core::FilePatch {
        path: path.into(),
        patch: bounded(&patch),
    }
}

fn bytes(path: &Path) -> Result<Vec<u8>> {
    const LIMIT: u64 = 16 * 1024 * 1024;
    let f = std::fs::File::open(path)?;
    ensure!(f.metadata()?.is_file(), "attachment is not a regular file");
    let mut bytes = vec![];
    f.take(LIMIT + 1).read_to_end(&mut bytes)?;
    ensure!((bytes.len() as u64) <= LIMIT, "attachment exceeds 16 MiB");
    Ok(bytes)
}

impl Wire {
    pub(super) fn compact_event(&mut self, end: Option<Option<String>>) -> Vec<Effect> {
        if end.is_some() {
            self.rich.compact_completed = end;
        }
        let Some(id) = self.rich.compact_id.as_ref() else {
            return vec![];
        };
        if self.rich.controls.values().any(|(key, _)| key == id) {
            return vec![];
        }
        let Some(error) = self.rich.compact_completed.take() else {
            return vec![];
        };
        self.active = false;
        self.turn = None;
        self.rich
            .compact_id
            .take()
            .map(|id| outcome(id, error))
            .into_iter()
            .collect()
    }
    /// Keep only server names, reported states and tool names. Native MCP
    /// status records may also contain complete transport configurations.
    pub(super) fn mcp_inventory(&mut self, rows: &[Value], append: bool) -> Effect {
        if !append {
            self.rich.mcp_rows.clear();
        }
        for row in rows {
            let Some(name) = row["name"].as_str() else {
                continue;
            };
            let status = row["status"]
                .as_str()
                .or_else(|| row["session"]["status"].as_str())
                .or_else(|| row["runtimeStatus"].as_str())
                .or_else(|| row["runtimeStatus"]["status"].as_str())
                .or_else(|| row["state"].as_str())
                .unwrap_or("");
            let entries = row.get("tools").unwrap_or(&row["session"]["tools"]);
            let tools = if let Some(map) = entries.as_object() {
                map.keys().cloned().collect::<Vec<_>>()
            } else {
                entries
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|t| t.as_str().or_else(|| t["name"].as_str()).map(str::to_owned))
                    .collect()
            };
            self.rich.mcp_rows.push(
                format!("{name} {status}\n{}", tools.join(", "))
                    .trim()
                    .to_owned(),
            );
        }
        let mut item = self.item("inventory:mcp".into(), ActivityKind::Mcp, "MCP servers");
        item.body = bounded(&self.rich.mcp_rows.join("\n\n"));
        item.status = format!("{} servers", self.rich.mcp_rows.len());
        self.activity(item)
    }
    pub(super) fn snapshot(&self) -> Effect {
        rich(ChatEvent::Capabilities {
            capabilities: self.rich.caps.clone(),
        })
    }
    pub(super) fn activity(&mut self, item: ActivityItem) -> Effect {
        self.rich.items.insert(item.id.clone(), item.clone());
        rich(ChatEvent::Activity { item })
    }
    pub(super) fn item(&self, id: String, kind: ActivityKind, title: &str) -> ActivityItem {
        self.rich
            .items
            .get(&id)
            .cloned()
            .unwrap_or_else(|| ActivityItem {
                id,
                kind,
                title: title.into(),
                turn_id: self.turn.clone(),
                ..Default::default()
            })
    }
    pub(super) fn capabilities_legacy(&self) -> Effect {
        Effect::Emit(Event::Capabilities {
            models: self.models.clone(),
            modes: self.modes.clone(),
        })
    }
    pub(super) fn rejected(&self, command: &Command, message: String) -> Effect {
        match command {
            Command::Control { id, .. } | Command::Steer { id, .. } => {
                outcome(id.clone(), Some(message))
            }
            other => Effect::Emit(Event::CommandRejected {
                command: other.kind(),
                message,
            }),
        }
    }
    pub(super) fn dispatch(&mut self, command: Command) -> Vec<Effect> {
        let id = match &command {
            Command::Control { id, .. } | Command::Steer { id, .. } => Some(id.clone()),
            _ => None,
        };
        let kind = command.kind();
        self.command(command).unwrap_or_else(|e| {
            vec![if let Some(id) = id {
                outcome(id, Some(e.to_string()))
            } else {
                Effect::Emit(Event::CommandRejected {
                    command: kind,
                    message: e.to_string(),
                })
            }]
        })
    }
    fn blocks(&self, parts: &[Input]) -> Result<Vec<Value>> {
        ensure!(!parts.is_empty(), "empty provider input");
        let mut remaining = 64 * 1024 * 1024;
        let mut blocks = Vec::with_capacity(parts.len());
        for part in parts {
            let block = match part {
                Input::Text { text } => json!({"type":"text","text":text}),
                Input::Resource { path } => {
                    let relative = path
                        .strip_prefix(&self.cwd)
                        .context("resource is outside the chat workspace")?;
                    if self.protocol == Protocol::Acp {
                        let uri = url::Url::from_file_path(path)
                            .map_err(|()| anyhow::anyhow!("invalid resource path"))?;
                        json!({"type":"resource_link","uri":uri.as_str(),"name":relative.to_string_lossy()})
                    } else {
                        json!({"type":"text","text":format!("@{}",relative.display())})
                    }
                }
                Input::File { path, mime } => self.file_block(path, mime, &mut remaining)?,
            };
            blocks.push(block);
        }
        Ok(blocks)
    }

    fn file_block(&self, path: &Path, mime: &str, remaining: &mut usize) -> Result<Value> {
        let family = mime.split_once('/').map(|(family, _)| family).unwrap_or("");
        let range = format!("{family}/*");
        ensure!(
            self.rich
                .caps
                .attachments
                .iter()
                .any(|entry| entry == mime || entry == &range || entry == "*/*"),
            "provider does not accept {mime}"
        );
        if self.protocol == Protocol::Codex && matches!(family, "image" | "audio") {
            let kind = if family == "image" {
                "localImage"
            } else {
                "localAudio"
            };
            return Ok(json!({"type":kind,"path":path}));
        }
        let file = bytes(path)?;
        *remaining = remaining
            .checked_sub(file.len())
            .context("combined embedded attachments exceed 64 MiB")?;
        match self.protocol {
            Protocol::Acp
                if matches!(family, "image" | "audio") && self.rich.acp_prompt[family] == true =>
            {
                Ok(json!({"type":family,"mimeType":mime,"data":STANDARD.encode(file)}))
            }
            Protocol::Acp if self.rich.acp_prompt["embeddedContext"] == true => {
                let uri = url::Url::from_file_path(path)
                    .map_err(|()| anyhow::anyhow!("invalid attachment path"))?;
                let mut resource = json!({"uri":uri.as_str(),"mimeType":mime});
                if family == "text" {
                    resource["text"] = json!(String::from_utf8(file)?);
                } else {
                    resource["blob"] = json!(STANDARD.encode(file));
                }
                Ok(json!({"type":"resource","resource":resource}))
            }
            Protocol::Claude if family == "image" || mime == "application/pdf" => {
                let kind = if mime == "application/pdf" {
                    "document"
                } else {
                    "image"
                };
                Ok(
                    json!({"type":kind,"source":{"type":"base64","media_type":mime,"data":STANDARD.encode(file)}}),
                )
            }
            Protocol::Muse if family == "image" => {
                Ok(json!({"type":"image","mediaType":mime,"base64Data":STANDARD.encode(file)}))
            }
            _ if family == "text" => Ok(json!({"type":"text","text":String::from_utf8(file)?})),
            _ => bail!("unsupported {mime} attachment"),
        }
    }
    pub(super) fn input(&mut self, parts: &[Input]) -> Result<Vec<Effect>> {
        ensure!(!self.active, "provider turn already active");
        let blocks = self.blocks(parts)?;
        self.active = true;
        self.rich.turn_key = Uuid::new_v4().to_string();
        Ok(vec![match self.protocol {
            Protocol::Acp => self.rpc(
                "session/prompt",
                json!({"sessionId":self.session,"prompt":blocks}),
            ),
            Protocol::Codex => self.rpc(
                "turn/start",
                json!({"threadId":self.session,"input":blocks}),
            ),
            Protocol::Muse => self.rpc(
                "turn/start",
                json!({"commandId":Uuid::now_v7(),"sessionId":self.session,"input":blocks}),
            ),
            Protocol::Claude => send(
                json!({"type":"user","session_id":self.session,"message":{"role":"user","content":blocks},"parent_tool_use_id":null}),
            ),
        }])
    }
    pub(super) fn steer(
        &mut self,
        id: String,
        expected: &str,
        parts: &[Input],
    ) -> Result<Vec<Effect>> {
        ensure!(
            self.rich.caps.steer && self.active && self.turn.as_deref() == Some(expected),
            "the selected provider turn is no longer available for steering"
        );
        let blocks = self.blocks(parts)?;
        self.rich.steers.insert(id.clone(), expected.into());
        Ok(vec![self.control_rpc(
            id,
            None,
            "turn/steer",
            if self.protocol==Protocol::Muse{json!({"commandId":Uuid::now_v7(),"sessionId":self.session,"expectedTurnId":expected,"input":blocks})}else{json!({"threadId":self.session,"expectedTurnId":expected,"input":blocks})},
        )])
    }
    pub(super) fn control_rpc(
        &mut self,
        id: String,
        action: Option<ControlAction>,
        method: &'static str,
        params: Value,
    ) -> Effect {
        let effect = self.rpc(method, params);
        if let Effect::Send(frame) = &effect {
            self.rich
                .controls
                .insert(frame["id"].to_string(), (id, action));
        }
        effect
    }
    pub(super) fn control(&mut self, id: String, action: ControlAction) -> Result<Vec<Effect>> {
        match &action {
            ControlAction::SetOption { id, value } => {
                ensure!(!self.active, "change session settings between turns");
                ensure!(
                    !self
                        .rich
                        .controls
                        .values()
                        .any(|(_, a)| matches!(a, Some(ControlAction::SetOption { .. }))),
                    "another setting change is pending"
                );
                let option = self
                    .rich
                    .caps
                    .options
                    .iter()
                    .find(|o| o.id == *id)
                    .context("session option is no longer available")?;
                ensure!(
                    option.choices.iter().any(|c| c.id == *value),
                    "value is no longer offered for this setting"
                );
            }
            ControlAction::Compact => ensure!(
                self.rich.caps.compact && !self.active,
                "compaction is unavailable during this turn"
            ),
            ControlAction::InspectMcp => ensure!(
                self.rich.caps.mcp
                    && !self
                        .rich
                        .controls
                        .values()
                        .any(|(_, a)| matches!(a, Some(ControlAction::InspectMcp))),
                "MCP inspection is unavailable or already running"
            ),
            ControlAction::Task { id, operation } => ensure!(
                self.rich
                    .items
                    .get(id)
                    .is_some_and(|item| item.actions.contains(operation)),
                "provider task action is no longer available"
            ),
        }
        match self.protocol {
            Protocol::Acp => self.acp_control(id, action),
            Protocol::Codex => self.codex_control(id, action),
            Protocol::Claude => self.claude_control(id, action),
            Protocol::Muse => self.muse_control(id, action),
        }
    }
}
