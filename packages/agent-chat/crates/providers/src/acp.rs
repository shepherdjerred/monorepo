use agent_chat_core::{ActivityKind, ChatEvent, ControlAction, DecisionOption};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};

use crate::{
    Choice, Event,
    rich::{bounded, choice, display, option, rich},
    wire::{Effect, NativeRequest, Wire, string, text},
};

fn flatten(entries: &Value, choices: &mut Vec<DecisionOption>) {
    for entry in entries.as_array().into_iter().flatten() {
        if let Some(value) = entry["value"].as_str() {
            choices.push(choice(value, entry["name"].as_str().unwrap_or(value)));
        } else {
            flatten(&entry["options"], choices);
        }
    }
}

impl Wire {
    fn acp_options(&mut self, result: &Value) {
        self.rich.acp_config = result.clone();
        self.rich.caps.options.clear();
        self.models.clear();
        self.modes.clear();
        if let Some(options) = result["configOptions"].as_array() {
            for row in options {
                let Some(key) = row["id"].as_str() else {
                    continue;
                };
                let category = row["category"].as_str().unwrap_or(key);
                let mut choices = vec![];
                let value = match row["type"].as_str() {
                    Some("select") => {
                        flatten(&row["options"], &mut choices);
                        row["currentValue"].as_str().unwrap_or("").to_owned()
                    }
                    Some("boolean") => {
                        choices.extend([choice("true", "On"), choice("false", "Off")]);
                        row["currentValue"]
                            .as_bool()
                            .map(|b| b.to_string())
                            .unwrap_or_default()
                    }
                    _ => continue,
                };
                if category == "mode" {
                    self.modes = choices.iter().map(|c| c.id.clone()).collect();
                }
                if category == "model" {
                    self.models = choices.iter().map(|c| c.id.clone()).collect();
                }
                let mut setting = option(key, row["name"].as_str().unwrap_or(key), &value, choices);
                setting.category = row["category"].as_str().map(str::to_owned);
                self.rich.caps.options.push(setting);
            }
        } else {
            for (key, section, list, current, id) in [
                (
                    "model",
                    "models",
                    "availableModels",
                    "currentModelId",
                    "modelId",
                ),
                ("mode", "modes", "availableModes", "currentModeId", "id"),
            ] {
                let Some(rows) = result[section][list].as_array() else {
                    continue;
                };
                let choices: Vec<_> = rows
                    .iter()
                    .filter_map(|r| {
                        let v = r[id].as_str()?;
                        Some(choice(v, r["name"].as_str().unwrap_or(v)))
                    })
                    .collect();
                let ids = choices.iter().map(|c| c.id.clone()).collect();
                if key == "model" {
                    self.models = ids;
                } else {
                    self.modes = ids;
                }
                self.rich.caps.options.push(option(
                    key,
                    if key == "model" { "Model" } else { "Mode" },
                    result[section][current].as_str().unwrap_or(""),
                    choices,
                ));
            }
        }
    }
    fn acp_setting(&self, key: &str, value: &str) -> Result<(&'static str, Value)> {
        if let Some(rows) = self.rich.acp_config["configOptions"].as_array() {
            let row = rows
                .iter()
                .find(|r| r["id"] == key)
                .context("setting no longer exists")?;
            let value = if row["type"] == "boolean" {
                json!(value.parse::<bool>()?)
            } else {
                json!(value)
            };
            Ok((
                "session/set_config_option",
                json!({"sessionId":self.session,"configId":key,"value":value}),
            ))
        } else if key == "model" {
            Ok((
                "session/set_model",
                json!({"sessionId":self.session,"modelId":value}),
            ))
        } else if key == "mode" {
            Ok((
                "session/set_mode",
                json!({"sessionId":self.session,"modeId":value}),
            ))
        } else {
            anyhow::bail!("unsupported setting")
        }
    }
    fn acp_next_setting(&mut self) -> Result<Vec<Effect>> {
        let (kind, wanted) = if let Some(v) = self.model.take() {
            ("model", v)
        } else if let Some(v) = self.mode.take() {
            ("mode", v)
        } else {
            return Ok(self.mark_ready(&self.session.clone()));
        };
        let key = self.rich.acp_config["configOptions"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|r| r["category"] == kind || r["id"] == kind)
            .and_then(|r| r["id"].as_str())
            .unwrap_or(kind);
        let select = self
            .rich
            .caps
            .options
            .iter()
            .find(|o| o.id == key)
            .context("agent did not advertise requested selector")?;
        ensure!(
            select.choices.iter().any(|c| c.id == wanted),
            "requested selection is unavailable on this host"
        );
        let (method, p) = self.acp_setting(key, &wanted)?;
        Ok(vec![self.rpc(method, p)])
    }
    pub(super) fn acp_result(&mut self, method: &str, result: &Value) -> Result<Vec<Effect>> {
        Ok(match method {
            "initialize" => {
                ensure!(result["protocolVersion"] == 1, "unsupported ACP version");
                let resume = result
                    .pointer("/agentCapabilities/sessionCapabilities/resume")
                    .is_some_and(Value::is_object);
                self.rich.caps.resumable = resume
                    || result.pointer("/agentCapabilities/loadSession") == Some(&json!(true));
                self.rich.acp_prompt = result["agentCapabilities"]["promptCapabilities"].clone();
                for (key, mime) in [
                    ("image", "image/*"),
                    ("audio", "audio/*"),
                    ("embeddedContext", "*/*"),
                ] {
                    if self.rich.acp_prompt[key] == true {
                        self.rich.caps.attachments.push(mime.into());
                    }
                }
                if let Some(sid) = self.resume.clone() {
                    ensure!(self.rich.caps.resumable, "agent cannot resume sessions");
                    self.rich.acp_loading = !resume;
                    vec![self.rpc(
                        if resume {
                            "session/resume"
                        } else {
                            "session/load"
                        },
                        json!({"sessionId":sid,"cwd":self.cwd,"mcpServers":[]}),
                    )]
                } else {
                    vec![self.rpc("session/new", json!({"cwd":self.cwd,"mcpServers":[]}))]
                }
            }
            "session/new" | "session/load" | "session/resume" => {
                self.session = if method == "session/new" {
                    string(result, "sessionId")?.into()
                } else {
                    let expected = self.resume.clone().context("missing resumed session")?;
                    if let Some(id) = result.get("sessionId") {
                        ensure!(
                            id.as_str() == Some(&expected),
                            "agent returned a different session on resume"
                        );
                    }
                    expected
                };
                // Apply early notifications only to their own negotiated session. The response
                // is authoritative when it contains configuration.
                let mut effects = vec![];
                let early = std::mem::take(&mut self.rich.acp_early);
                for (method, p) in early {
                    if p["sessionId"] == self.session
                        || self
                            .rich
                            .acp_children
                            .contains_key(p["sessionId"].as_str().unwrap_or(""))
                        || p.get("sessionId").is_none()
                    {
                        effects.extend(self.acp_update(&method, &p)?);
                    }
                }
                self.rich.acp_loading = false;
                if result.get("configOptions").is_some() || self.rich.acp_config.is_null() {
                    self.acp_options(result);
                }
                effects.push(self.capabilities_legacy());
                effects.push(self.snapshot());
                effects.extend(self.acp_next_setting()?);
                effects
            }
            "session/set_config_option" | "session/set_mode" | "session/set_model" => {
                let mut effects = vec![];
                if result["configOptions"].is_array() {
                    self.acp_options(result);
                    effects.extend([self.capabilities_legacy(), self.snapshot()]);
                }
                effects.extend(self.acp_next_setting()?);
                effects
            }
            "session/prompt" => self.finish(match result["stopReason"].as_str() {
                Some("max_tokens") => Some("Provider reached its output token limit.".into()),
                Some("max_turn_requests") => Some("Provider reached its request limit.".into()),
                Some("refusal") => Some("Provider declined this request.".into()),
                _ => None,
            }),
            _ => vec![],
        })
    }

    pub(super) fn acp_control(&mut self, id: String, action: ControlAction) -> Result<Vec<Effect>> {
        let (method, p) = match &action {
            ControlAction::SetOption { id, value } => self.acp_setting(id, value)?,
            ControlAction::Compact => {
                self.active = true;
                (
                    "session/prompt",
                    json!({"sessionId":self.session,"prompt":[{"type":"text","text":"/compact"}]}),
                )
            }
            ControlAction::InspectMcp => ("_x.ai/mcp/list", json!({"sessionId":self.session})),
            ControlAction::Task { id: task, .. } => {
                let child = self
                    .rich
                    .task_keys
                    .get(task)
                    .cloned()
                    .context("unknown child session")?;
                let mut effects = self.acp_cancel(&child);
                effects.push(crate::rich::outcome(id, None));
                return Ok(effects);
            }
        };
        Ok(vec![self.control_rpc(id, Some(action), method, p)])
    }
    pub(super) fn acp_control_result(
        &mut self,
        action: &Option<ControlAction>,
        result: &Value,
    ) -> Result<Vec<Effect>> {
        Ok(match action {
            Some(ControlAction::SetOption { id, value }) => {
                if result["configOptions"].is_array() {
                    self.acp_options(result);
                } else if let Some(o) = self.rich.caps.options.iter_mut().find(|o| o.id == *id) {
                    o.value = value.clone();
                }
                vec![self.capabilities_legacy(), self.snapshot()]
            }
            Some(ControlAction::Compact) => {
                self.active = false;
                vec![]
            }
            Some(ControlAction::InspectMcp) => vec![
                self.mcp_inventory(
                    result.get("result").unwrap_or(result)["servers"]
                        .as_array()
                        .context("missing MCP catalog")?,
                    false,
                ),
            ],
            _ => vec![],
        })
    }
    pub(super) fn acp_cancel(&mut self, session: &str) -> Vec<Effect> {
        let mut effects = vec![crate::wire::send(
            json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":session}}),
        )];
        let requests = self
            .rich
            .acp_permissions
            .values()
            .filter(|(_, s)| s == session)
            .cloned()
            .collect::<Vec<_>>();
        for (id, _) in requests {
            self.rich.acp_permissions.remove(&id.to_string());
            effects.push(self.response(&id, json!({"outcome":{"outcome":"cancelled"}})));
            effects.extend(self.withdraw(&NativeRequest::Rpc(id)));
        }
        effects
    }

    pub(super) fn acp_event(
        &mut self,
        method: &str,
        p: &Value,
        id: Option<&Value>,
    ) -> Result<Vec<Effect>> {
        if let Some(id) = id {
            if self.ready
                && p["sessionId"].as_str().is_some_and(|sid| {
                    sid != self.session && !self.rich.acp_children.contains_key(sid)
                })
            {
                return Ok(vec![self.unsupported(id, method)]);
            }
            return match method.trim_start_matches('_') {
                "session/request_permission" => {
                    self.rich.acp_permissions.insert(
                        id.to_string(),
                        (
                            id.clone(),
                            p["sessionId"].as_str().unwrap_or(&self.session).into(),
                        ),
                    );
                    let options = p["options"]
                        .as_array()
                        .context("missing ACP permission options")?
                        .iter()
                        .map(|o| {
                            let key = string(o, "optionId")?;
                            Ok((
                                Choice {
                                    id: key.into(),
                                    label: string(o, "name")?.into(),
                                },
                                vec![self.response(
                                    id,
                                    json!({"outcome":{"outcome":"selected","optionId":key}}),
                                )],
                            ))
                        })
                        .collect::<Result<Vec<_>>>()?;
                    let tool = &p["toolCall"];
                    let title = tool["title"].as_str().unwrap_or("Tool permission");
                    let detail = tool
                        .get("rawInput")
                        .filter(|v| !v.is_null())
                        .or_else(|| tool.get("locations").filter(|v| !v.is_null()));
                    let title = match detail {
                        Some(value) => format!("{title}\n{value}"),
                        None => title.to_owned(),
                    };
                    let kind = if tool["kind"] == "execute" {
                        agent_chat_core::RequestKind::ApproveCommand
                    } else {
                        agent_chat_core::RequestKind::ApproveAction
                    };
                    self.offer(NativeRequest::Rpc(id.clone()), kind, title, options, None)
                }
                "cursor/create_plan" => {
                    let plan = string(p, "plan")?.to_owned();
                    let mut row = self.item(
                        format!("cursor-plan:{}", p.get("toolCallId").unwrap_or(id)),
                        ActivityKind::Plan,
                        p["title"].as_str().unwrap_or("Plan"),
                    );
                    row.body = bounded(&plan);
                    let activity = self.activity(row);
                    let choices = [("accepted", "Accept plan"), ("rejected", "Reject plan")]
                        .into_iter()
                        .map(|(action, label)| {
                            (
                                Choice {
                                    id: action.into(),
                                    label: label.into(),
                                },
                                vec![self.response(id, json!({"outcome":{"outcome":action}}))],
                            )
                        })
                        .collect();
                    let mut events = vec![activity];
                    events.extend(self.offer(
                        NativeRequest::Rpc(id.clone()),
                        agent_chat_core::RequestKind::ReviewPlan,
                        plan,
                        choices,
                        None,
                    )?);
                    Ok(events)
                }
                "cursor/ask_question" => self.questions(
                    super::questions::Source::Cursor(id.clone()),
                    &p["questions"],
                ),
                _ => Ok(vec![self.unsupported(id, method)]),
            };
        }
        let method = method.trim_start_matches('_');
        if self.session.is_empty() {
            // A load can replay thousands of transcript entries. Retain only metadata
            // necessary to reconstruct this connection's current capabilities.
            let tag = p["update"]["sessionUpdate"].as_str().unwrap_or("");
            if (matches!(
                tag,
                "available_commands_update" | "config_option_update" | "subagent_update"
            ) || method.starts_with("x.ai/mcp/"))
                && self.rich.acp_early.len() < 256
            {
                self.rich.acp_early.push((method.into(), p.clone()));
            }
            return Ok(vec![]);
        }
        if p["sessionId"]
            .as_str()
            .is_some_and(|sid| sid != self.session && !self.rich.acp_children.contains_key(sid))
        {
            return Ok(vec![]);
        }
        self.acp_update(method, p)
    }
    fn acp_update(&mut self, method: &str, p: &Value) -> Result<Vec<Effect>> {
        let u = &p["update"];
        let sid = p["sessionId"].as_str().unwrap_or(&self.session).to_owned();
        let child = self.rich.acp_children.contains_key(&sid);
        let parent = child.then(|| format!("subagent:{sid}"));
        if method != "session/update" {
            if method == "cursor/update_todos" {
                let rows = self.rich.cursor_todos.entry(sid.clone()).or_default();
                if p["merge"] != true {
                    rows.clear();
                }
                for todo in p["todos"].as_array().into_iter().flatten() {
                    let id = string(todo, "id")?;
                    if let Some(old) = rows.iter_mut().find(|old| old["id"] == id) {
                        *old = todo.clone();
                    } else {
                        rows.push(todo.clone());
                    }
                }
                let body = rows
                    .iter()
                    .map(|v| format!("{}  {}", display(&v["status"]), display(&v["content"])))
                    .collect::<Vec<_>>()
                    .join("\n");
                let mut row = self.item(format!("cursor-todos:{sid}"), ActivityKind::Plan, "Tasks");
                row.body = bounded(&body);
                row.parent_id = parent;
                return Ok(vec![self.activity(row)]);
            }
            if method == "cursor/task" {
                let id = string(p, "toolCallId")?;
                let mut row = self.item(
                    format!("{sid}:tool:{id}"),
                    ActivityKind::Agent,
                    p["description"].as_str().unwrap_or("Agent task"),
                );
                row.kind = ActivityKind::Agent;
                row.title = p["description"].as_str().unwrap_or("Agent task").into();
                row.body = bounded(&display(&p["prompt"]));
                row.status = "completed".into();
                row.parent_id = parent;
                return Ok(vec![self.activity(row)]);
            }
            if self.provider == "grok" && method.starts_with("x.ai/mcp/") {
                self.rich.caps.mcp = true;
                return Ok(vec![self.snapshot()]);
            }
            if matches!(method, "x.ai/session/update" | "x.ai/session_notification")
                && u["sessionUpdate"] == "diff_review"
            {
                return Ok(vec![Effect::Emit(Event::Tool {
                    title: "Diff review".into(),
                    detail: display(&u["path"]),
                })]);
            }
            return Ok(vec![]);
        }
        let kind = u["sessionUpdate"].as_str().unwrap_or("");
        let mut item = match kind {
            "available_commands_update" if !child => {
                self.rich.caps.commands = u["availableCommands"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|c| c["name"].as_str().map(str::to_owned))
                    .collect();
                self.rich.caps.compact = self
                    .rich
                    .caps
                    .commands
                    .iter()
                    .any(|s| s.trim_start_matches('/') == "compact");
                return Ok(vec![self.snapshot()]);
            }
            "config_option_update" if !child => {
                self.acp_options(u);
                return Ok(vec![self.capabilities_legacy(), self.snapshot()]);
            }
            "current_mode_update" if !child => {
                if let Some(o) = self.rich.caps.options.iter_mut().find(|o| o.id == "mode") {
                    o.value = display(&u["currentModeId"]);
                }
                return Ok(vec![self.snapshot()]);
            }
            "usage_update" if !child => {
                return Ok(u["used"]
                    .as_u64()
                    .map(|used| {
                        rich(ChatEvent::Context {
                            used,
                            capacity: u["size"].as_u64(),
                        })
                    })
                    .into_iter()
                    .collect());
            }
            "agent_message_chunk" if !child => {
                return Ok(u["content"]["text"]
                    .as_str()
                    .map(text)
                    .into_iter()
                    .collect());
            }
            "agent_thought_chunk" | "agent_message_chunk" => {
                let mut item = self.item(
                    format!(
                        "{sid}:{kind}:{}:{}",
                        self.rich.turn_key,
                        u["messageId"].as_str().unwrap_or("")
                    ),
                    if kind == "agent_thought_chunk" {
                        ActivityKind::Thought
                    } else {
                        ActivityKind::Agent
                    },
                    if kind == "agent_thought_chunk" {
                        "Agent reasoning"
                    } else {
                        "Agent message"
                    },
                );
                if let Some(chunk) = u["content"]["text"].as_str() {
                    item.body = bounded(&(item.body + chunk));
                }
                item
            }
            "tool_call" | "tool_call_update" => {
                let id = string(u, "toolCallId")?;
                let mut item = self.item(format!("{sid}:tool:{id}"), ActivityKind::Tool, id);
                if let Some(s) = u["title"].as_str() {
                    item.title = s.into();
                }
                if let Some(s) = u["status"].as_str() {
                    item.status = s.into();
                }
                if u["kind"] == "execute" {
                    item.kind = ActivityKind::Command;
                }
                if let Some(content) = u["content"].as_array() {
                    item.patches = content
                        .iter()
                        .filter(|v| v["type"] == "diff")
                        .filter_map(|v| {
                            Some(crate::rich::edit_excerpt(
                                v["path"].as_str()?,
                                v["oldText"].as_str().unwrap_or(""),
                                v["newText"].as_str()?,
                            ))
                        })
                        .collect();
                }
                let fields = ["rawInput", "locations", "content", "rawOutput"];
                let patch = self.rich.acp_tools.entry(item.id.clone()).or_default();
                for key in fields {
                    if let Some(v) = u.get(key) {
                        if v.is_null() {
                            patch.remove(key);
                        } else {
                            patch.insert(key, display(v));
                        }
                    }
                }
                item.body = bounded(
                    &fields
                        .into_iter()
                        .filter_map(|key| patch.get(key).map(|v| format!("{key}: {v}")))
                        .collect::<Vec<_>>()
                        .join("\n"),
                );
                item
            }
            "plan" => {
                let mut item = self.item(
                    format!("{sid}:plan:{}", self.rich.turn_key),
                    ActivityKind::Plan,
                    "Plan",
                );
                item.body = u["entries"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|e| format!("{}  {}", display(&e["status"]), display(&e["content"])))
                    .collect::<Vec<_>>()
                    .join("\n");
                item
            }
            "compaction_update" | "compaction_summary_chunk" => {
                let mut item = self.item(
                    format!("{sid}:compact:{}", string(u, "compactionId")?),
                    ActivityKind::Compaction,
                    "Context compaction",
                );
                if let Some(s) = u["status"].as_str() {
                    item.status = s.into();
                }
                if let Some(summary) = u.get("summary") {
                    item.body = summary
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|v| v["text"].as_str())
                        .collect::<String>();
                }
                if let Some(s) = u["content"]["text"].as_str() {
                    item.body = bounded(&(item.body + s));
                }
                if let Some(s) = u["error"].as_str() {
                    item.body = bounded(&(item.body + "\n" + s));
                }
                item
            }
            "subagent_update" => {
                let sub = string(u, "sessionId")?;
                if sub == self.session {
                    return Ok(vec![]);
                }
                self.rich.acp_children.insert(sub.into(), sid.clone());
                let mut item = self.item(format!("subagent:{sub}"), ActivityKind::Agent, sub);
                item.work = Some(agent_chat_core::WorkKind::Child);
                if let Some(s) = u.get("title") {
                    item.title = s.as_str().unwrap_or(sub).into();
                }
                if let Some(s) = u.get("description") {
                    item.body = display(s);
                }
                if !self.rich.acp_loading {
                    if let Some(v) = u.get("capabilities") {
                        item.actions = if v["cancel"].is_object() {
                            vec!["stop".into()]
                        } else {
                            vec![]
                        };
                    }
                    if let Some(v) = u.get("state") {
                        item.status = display(&v["state"]);
                    }
                }
                self.rich.task_keys.insert(item.id.clone(), sub.into());
                item
            }
            "session_message" | "session_message_chunk" => {
                let mut item = self.item(
                    format!("{sid}:message:{}", string(u, "messageId")?),
                    ActivityKind::Agent,
                    "Agent message",
                );
                if let Some(v) = u.get("content") {
                    if let Some(s) = v["text"].as_str() {
                        item.body = bounded(&(item.body + s));
                    } else {
                        item.body = v
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(|v| v["text"].as_str())
                            .collect::<String>();
                    }
                }
                item
            }
            _ => return Ok(vec![]),
        };
        item.parent_id = parent;
        item.body = bounded(&item.body);
        Ok(vec![self.activity(item)])
    }
}
