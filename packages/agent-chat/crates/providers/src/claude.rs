use agent_chat_core::{ActivityKind, ChatEvent, ControlAction};
use anyhow::{Context, Result, bail};
use serde_json::{Value, json};

use crate::{
    Choice,
    questions::Source,
    rich::{bounded, choice, display, option, outcome, rich},
    wire::{Effect, NativeRequest, Wire, send, string, text},
};

impl Wire {
    fn claude_options(&mut self) {
        let caps = &mut self.rich.caps;
        let model = self.model.as_deref().unwrap_or("");
        let rows = &self.rich.native_models;
        let model_row = rows
            .iter()
            .find(|r| r["value"] == model || r["resolvedModel"] == model);
        self.models = rows
            .iter()
            .filter_map(|m| m["value"].as_str().map(str::to_owned))
            .collect();
        self.modes = if self.rich.claude_cli_modes.is_empty() {
            vec!["manual".into(), "plan".into()]
        } else {
            self.rich.claude_cli_modes.clone()
        };
        let choices = self
            .modes
            .iter()
            .map(|id| {
                choice(
                    id,
                    match id.as_str() {
                        "manual" | "default" => "Manual",
                        "auto" => "Auto",
                        "plan" => "Plan",
                        "acceptEdits" => "Accept edits",
                        "dontAsk" => "Don't ask",
                        "bypassPermissions" => "Bypass permissions",
                        other => other,
                    },
                )
            })
            .collect();
        let mut current = self.mode.as_deref().unwrap_or("manual");
        if current == "default" && self.modes.iter().any(|v| v == "manual") {
            current = "manual";
        }
        caps.options.clear();
        if !self.models.is_empty() {
            caps.options.push(option(
                "model",
                "Model",
                model_row.and_then(|r| r["value"].as_str()).unwrap_or(model),
                rows.iter()
                    .filter_map(|r| {
                        let id = r["value"].as_str()?;
                        Some(choice(id, r["displayName"].as_str().unwrap_or(id)))
                    })
                    .collect(),
            ));
        }
        caps.options
            .push(option("mode", "Permission mode", current, choices));
        if let Some(levels) = model_row.and_then(|row| row["supportedEffortLevels"].as_array())
            && !levels.is_empty()
        {
            caps.options.push(option(
                "effort",
                "Reasoning effort",
                self.rich.effort.as_deref().unwrap_or(""),
                levels
                    .iter()
                    .filter_map(|v| v.as_str().map(|s| choice(s, s)))
                    .collect(),
            ));
        }
        caps.mcp = true;
        caps.attachments = [
            "image/png",
            "image/jpeg",
            "image/webp",
            "image/gif",
            "application/pdf",
            "text/*",
        ]
        .map(str::to_owned)
        .into();
        caps.compact = caps
            .commands
            .iter()
            .any(|s| s.trim_start_matches('/') == "compact");
    }
    pub(super) fn claude_control(
        &mut self,
        id: String,
        action: ControlAction,
    ) -> Result<Vec<Effect>> {
        let req = match &action {
            ControlAction::SetOption { id, value } => match id.as_str() {
                "model" => json!({"subtype":"set_model","model":value}),
                "mode" => json!({"subtype":"set_permission_mode","mode":value}),
                "effort" => {
                    json!({"subtype":"apply_flag_settings","settings":{"effortLevel":value}})
                }
                _ => bail!("unsupported Claude setting"),
            },
            ControlAction::Compact => {
                self.rich.claude_compact = Some(id);
                self.active = true;
                return Ok(vec![send(
                    json!({"type":"user","session_id":self.session,"message":{"role":"user","content":"/compact"},"parent_tool_use_id":null}),
                )]);
            }
            ControlAction::InspectMcp => json!({"subtype":"mcp_status"}),
            ControlAction::Task { id, operation } => {
                let key = self.rich.task_keys.get(id).context("unknown task")?;
                match operation.as_str() {
                    "stop" => json!({"subtype":"stop_task","task_id":key}),
                    "output" => json!({"subtype":"get_task_output","task_id":key}),
                    "background" => json!({"subtype":"background_tasks","tool_use_id":key}),
                    _ => bail!("unsupported task operation"),
                }
            }
        };
        let key = uuid::Uuid::new_v4().to_string();
        self.rich.controls.insert(key.clone(), (id, Some(action)));
        Ok(vec![send(
            json!({"type":"control_request","request_id":key,"request":req}),
        )])
    }
    pub(super) fn claude_initialize(&self) -> Effect {
        send(
            json!({"type":"control_request","request_id":"init","request":{"subtype":"initialize"}}),
        )
    }

    pub(super) fn claude_decision(id: &Value, response: Value) -> Effect {
        send(
            json!({"type":"control_response","response":{"subtype":"success","request_id":id,"response":response}}),
        )
    }

    pub(super) fn claude_frame(&mut self, frame: &Value) -> Result<Vec<Effect>> {
        match frame["type"].as_str() {
            Some("rate_limit_event") => Ok(vec![Effect::Emit(crate::Event::UsageChanged)]),
            Some("control_response") => {
                let r = &frame["response"];
                if let Some(key) = r["request_id"].as_str() {
                    if key == "permission-policy" {
                        let effective = &r["response"]["effective"];
                        let permissions = &effective["permissions"];
                        if r["subtype"] != "success"
                            || effective["disableAutoMode"] == "disable"
                            || permissions["disableAutoMode"] == "disable"
                        {
                            self.rich.claude_cli_modes.retain(|v| v != "auto");
                        }
                        if r["subtype"] != "success"
                            || permissions["disableBypassPermissionsMode"] == "disable"
                        {
                            self.rich
                                .claude_cli_modes
                                .retain(|v| v != "bypassPermissions");
                        }
                        self.claude_options();
                        return Ok(vec![
                            self.capabilities_legacy(),
                            self.snapshot(),
                            Self::claude_context(),
                        ]);
                    }
                    if key.starts_with("context:") {
                        let v = &r["response"];
                        let mut events: Vec<_> = v["totalTokens"]
                            .as_u64()
                            .map(|used| {
                                rich(ChatEvent::Context {
                                    used,
                                    capacity: v["maxTokens"].as_u64(),
                                })
                            })
                            .into_iter()
                            .collect();
                        if self.model.is_none()
                            && let Some(model) = v["model"].as_str()
                        {
                            self.model = Some(model.into());
                            self.claude_options();
                            events.push(self.snapshot());
                        }
                        if !self.ready {
                            events.extend(self.mark_ready(&self.session.clone()));
                        }
                        return Ok(events);
                    }
                    if let Some((id, action)) = self.rich.controls.remove(key) {
                        if r["subtype"] == "error" {
                            return Ok(vec![outcome(
                                id,
                                Some(
                                    r["error"]
                                        .as_str()
                                        .unwrap_or("Claude rejected control")
                                        .into(),
                                ),
                            )]);
                        }
                        let mut effects = vec![];
                        match action {
                            Some(ControlAction::SetOption { id, value }) => {
                                match id.as_str() {
                                    "model" => self.model = Some(value),
                                    "mode" => self.mode = Some(value),
                                    "effort" => self.rich.effort = Some(value),
                                    _ => {}
                                }
                                self.claude_options();
                                effects.push(self.snapshot());
                            }
                            Some(ControlAction::InspectMcp) => {
                                effects.push(
                                    self.mcp_inventory(
                                        r["response"]["mcpServers"]
                                            .as_array()
                                            .context("Claude omitted MCP server list")?,
                                        false,
                                    ),
                                );
                            }
                            Some(ControlAction::Task { id, operation })
                                if operation == "output" =>
                            {
                                if let Some(mut item) = self.rich.items.get(&id).cloned() {
                                    item.body =
                                        bounded(r["response"]["output"].as_str().unwrap_or(""));
                                    effects.push(self.activity(item));
                                }
                            }
                            _ => {}
                        }
                        effects.push(outcome(id, None));
                        return Ok(effects);
                    }
                }
                if r["subtype"] == "error" {
                    bail!(
                        "Claude control request failed: {}",
                        r["error"].as_str().unwrap_or("unspecified")
                    );
                }
                if r["request_id"] == "init" {
                    let init = &r["response"];
                    if let Some(mode) = init["current_permission_mode"].as_str() {
                        self.mode = Some(mode.into());
                    }
                    self.rich.native_models =
                        init["models"].as_array().cloned().unwrap_or_default();
                    self.rich.caps.commands = init["commands"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter(|c| c["isTerminalOnly"] != true)
                        .filter_map(|c| c["name"].as_str().map(str::to_owned))
                        .collect();
                    self.claude_options();
                    if !self.rich.claude_cli_modes.is_empty() {
                        return Ok(vec![send(
                            json!({"type":"control_request","request_id":"permission-policy","request":{"subtype":"get_settings"}}),
                        )]);
                    }
                    return Ok(vec![
                        self.capabilities_legacy(),
                        self.snapshot(),
                        Self::claude_context(),
                    ]);
                }
                Ok(vec![])
            }
            Some("control_request") => {
                let id = frame
                    .get("request_id")
                    .context("Claude control request omitted id")?;
                let r = &frame["request"];
                if r["subtype"] != "can_use_tool" {
                    return Ok(vec![send(
                        json!({"type":"control_response","response":{"subtype":"error","request_id":id,"error":"Unsupported control request"}}),
                    )]);
                }
                let tool = string(r, "tool_name")?;
                let input = &r["input"];
                if tool == "AskUserQuestion" {
                    return self.questions(
                        Source::Claude {
                            id: id.clone(),
                            input: input.clone(),
                        },
                        &input["questions"],
                    );
                }
                let options = [
                    (
                        "allow",
                        "Allow once",
                        json!({"behavior":"allow","updatedInput":input}),
                    ),
                    (
                        "deny",
                        "Deny",
                        json!({"behavior":"deny","message":"User denied this tool request"}),
                    ),
                ]
                .into_iter()
                .map(|(key, label, response)| {
                    (
                        Choice {
                            id: key.into(),
                            label: label.into(),
                        },
                        vec![Self::claude_decision(id, response)],
                    )
                })
                .collect();
                self.offer(
                    NativeRequest::Rpc(id.clone()),
                    match tool {
                        "Bash" | "PowerShell" => agent_chat_core::RequestKind::ApproveCommand,
                        "ExitPlanMode" => agent_chat_core::RequestKind::ReviewPlan,
                        _ => agent_chat_core::RequestKind::ApproveAction,
                    },
                    format!("{tool}\n{input}"),
                    options,
                    None,
                )
            }
            Some("control_cancel_request") => {
                let id = frame
                    .get("request_id")
                    .context("Claude cancellation omitted its request ID")?;
                Ok(self.withdraw(&NativeRequest::Rpc(id.clone())))
            }
            Some("system") => self.claude_system(frame),
            Some("tool_progress") => {
                let mut item = self.item(
                    string(frame, "tool_use_id")?.into(),
                    ActivityKind::Tool,
                    string(frame, "tool_name")?,
                );
                item.status = "running".into();
                item.parent_id = frame["parent_tool_use_id"].as_str().map(str::to_owned);
                Ok(vec![self.activity(item)])
            }
            Some("stream_event") if frame["parent_tool_use_id"].is_null() => {
                let e = &frame["event"];
                if e["type"] == "message_start" {
                    self.claude_deltas = false;
                }
                if e["type"] == "content_block_delta" && e["delta"]["type"] == "text_delta" {
                    self.claude_deltas = true;
                    return Ok(vec![text(string(&e["delta"], "text")?)]);
                }
                Ok(vec![])
            }
            Some("assistant") => {
                let mut effects = vec![];
                for block in frame["message"]["content"].as_array().into_iter().flatten() {
                    match block["type"].as_str() {
                        Some("text")
                            if frame["parent_tool_use_id"].is_null() && !self.claude_deltas =>
                        {
                            effects.push(text(string(block, "text")?))
                        }
                        Some("tool_use") => {
                            let name = string(block, "name")?;
                            let kind = match name {
                                "Bash" => ActivityKind::Command,
                                "Agent" | "Task" => ActivityKind::Agent,
                                "TodoWrite" | "EnterPlanMode" | "ExitPlanMode" => {
                                    ActivityKind::Plan
                                }
                                _ if name.starts_with("mcp__") => ActivityKind::Mcp,
                                _ => ActivityKind::Tool,
                            };
                            let id = string(block, "id")?;
                            let mut item = self.item(id.into(), kind, name);
                            item.kind = kind;
                            let input = &block["input"];
                            item.waiting_on_work = frame["parent_tool_use_id"].is_null()
                                && name == "TaskOutput"
                                && input["block"].as_bool().unwrap_or(true);
                            if name == "Edit"
                                && let (Some(path), Some(before), Some(after)) = (
                                    input["file_path"].as_str(),
                                    input["old_string"].as_str(),
                                    input["new_string"].as_str(),
                                )
                            {
                                item.patches = vec![crate::rich::edit_excerpt(path, before, after)];
                            }
                            item.body = display(&block["input"]);
                            item.status = "running".into();
                            item.parent_id =
                                frame["parent_tool_use_id"].as_str().map(str::to_owned);
                            if matches!(kind, ActivityKind::Command | ActivityKind::Agent) {
                                item.actions = vec!["background".into()];
                                self.rich.task_keys.insert(id.into(), id.into());
                            }
                            effects.push(self.activity(item));
                        }
                        Some("thinking") => {
                            let Some(thought) = block["thinking"].as_str() else {
                                continue;
                            };
                            let mut item = self.item(
                                format!("thought:{}:{}", display(&frame["uuid"]), effects.len()),
                                ActivityKind::Thought,
                                "Agent reasoning",
                            );
                            item.body = bounded(thought);
                            item.parent_id =
                                frame["parent_tool_use_id"].as_str().map(str::to_owned);
                            effects.push(self.activity(item));
                        }
                        Some("text") if frame["parent_tool_use_id"].is_string() => {
                            let mut item = self.item(
                                format!("child-message:{}", display(&frame["uuid"])),
                                ActivityKind::Agent,
                                "Agent message",
                            );
                            item.body = bounded(&(item.body + string(block, "text")?));
                            item.parent_id =
                                frame["parent_tool_use_id"].as_str().map(str::to_owned);
                            effects.push(self.activity(item));
                        }
                        _ => {}
                    }
                }
                Ok(effects)
            }
            Some("user") => {
                let mut effects = vec![];
                for block in frame["message"]["content"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|b| b["type"] == "tool_result")
                {
                    if let Some(mut item) = block["tool_use_id"]
                        .as_str()
                        .and_then(|id| self.rich.items.get(id))
                        .cloned()
                    {
                        item.status = if block["is_error"] == true {
                            "failed"
                        } else {
                            "completed"
                        }
                        .into();
                        item.body =
                            bounded(&format!("{}\n{}", item.body, display(&block["content"])));
                        item.actions.clear();
                        effects.push(self.activity(item));
                    }
                }
                Ok(effects)
            }
            Some("result") => {
                let failed = frame["is_error"] == true || frame["subtype"] != "success";
                let error = failed.then(|| {
                    frame["result"]
                        .as_str()
                        .or_else(|| frame["errors"].get(0).and_then(Value::as_str))
                        .unwrap_or("Claude Code turn failed")
                        .to_owned()
                });
                let mut effects = if let Some(id) = self.rich.claude_compact.take() {
                    self.active = false;
                    vec![outcome(id, error)]
                } else {
                    self.finish(error)
                };
                effects.push(Self::claude_context());
                Ok(effects)
            }
            _ => Ok(vec![]),
        }
    }
    fn claude_context() -> Effect {
        send(
            json!({"type":"control_request","request_id":format!("context:{}",uuid::Uuid::new_v4()),"request":{"subtype":"get_context_usage","detail":"summary"}}),
        )
    }
    fn claude_task_key(&self, id: &str) -> String {
        self.rich
            .claude_task_runs
            .get(id)
            .map_or_else(|| format!("task:{id}"), |run| format!("task:{id}:{run}"))
    }
    fn claude_task(&mut self, frame: &Value, background: bool) -> Result<Vec<Effect>> {
        let id = string(frame, "task_id")?;
        let mut effects = vec![];
        if let Some(run) = frame["run_id"].as_str() {
            if let Some(current) = self.rich.claude_task_runs.get(id) {
                if current.as_str() > run {
                    return Ok(vec![]);
                }
                if current != run
                    && let Some(mut old) = self.rich.items.get(&self.claude_task_key(id)).cloned()
                {
                    old.actions.clear();
                    old.status = "superseded".into();
                    effects.push(self.activity(old));
                }
            }
            self.rich.claude_task_runs.insert(id.into(), run.into());
        }
        let key = self.claude_task_key(id);
        let task_type = frame["task_type"].as_str().unwrap_or("");
        let command = matches!(
            task_type,
            "local_bash" | "local_shell" | "monitor" | "local_monitor" | "bash" | "shell"
        );
        let mut item = self.item(
            key.clone(),
            if command {
                ActivityKind::Command
            } else {
                ActivityKind::Agent
            },
            id,
        );
        self.rich.task_keys.insert(key, id.into());
        if let Some(parent) = frame["parent_task_id"].as_str() {
            item.parent_id = Some(self.claude_task_key(parent));
        } else if let Some(tool) = frame["tool_use_id"].as_str() {
            item.parent_id = Some(tool.into());
        }
        let patch = frame.get("patch").unwrap_or(frame);
        if let Some(s) = patch["description"].as_str() {
            item.title = bounded(s);
        }
        if let Some(s) = patch["summary"]
            .as_str()
            .or_else(|| patch["error"].as_str())
        {
            item.body = bounded(s);
        }
        if let Some(s) = patch["status"].as_str() {
            item.status = s.into();
        }
        if item.status.is_empty() {
            item.status = "running".into();
        }
        if (background || patch["is_backgrounded"] == true)
            && matches!(
                item.status.as_str(),
                "running" | "pending" | "no longer listed"
            )
        {
            item.status = "background".into();
        }
        if item.kind == ActivityKind::Command && item.status == "background" {
            item.work = Some(agent_chat_core::WorkKind::BackgroundCommand);
        } else if matches!(
            task_type,
            "local_agent" | "remote_agent" | "in_process_teammate"
        ) {
            item.work = Some(agent_chat_core::WorkKind::Child);
        }
        item.actions.clear();
        if matches!(
            item.status.as_str(),
            "running" | "background" | "paused" | "pending"
        ) {
            item.actions.push("stop".into());
        }
        if item.kind == ActivityKind::Command {
            item.actions.push("output".into());
        }
        effects.push(self.activity(item));
        Ok(effects)
    }
    fn claude_system(&mut self, frame: &Value) -> Result<Vec<Effect>> {
        match frame["subtype"].as_str() {
            Some("init") => {
                if let Some(s) = frame["model"].as_str() {
                    self.model = Some(s.into());
                }
                if let Some(s) = frame["permissionMode"].as_str() {
                    self.mode = Some(s.into());
                }
                if let Some(commands) = frame["slash_commands"].as_array() {
                    self.rich.caps.commands = commands
                        .iter()
                        .filter_map(Value::as_str)
                        .filter(|s| {
                            !frame["terminal_slash_commands"]
                                .as_array()
                                .is_some_and(|v| v.iter().any(|cmd| cmd == s))
                        })
                        .map(str::to_owned)
                        .collect();
                }
                self.claude_options();
                let mut effects = vec![self.snapshot()];
                if let Some(rows) = frame["mcp_servers"].as_array() {
                    effects.push(self.mcp_inventory(rows, false));
                }
                Ok(effects)
            }
            Some("compact_boundary") => {
                let mut item = self.item(
                    format!("compact:{}", string(frame, "uuid")?),
                    ActivityKind::Compaction,
                    "Context compaction",
                );
                let meta = &frame["compact_metadata"];
                item.status = "completed".into();
                item.body = format!(
                    "{} · {} tokens before compaction",
                    display(&meta["trigger"]),
                    display(&meta["pre_tokens"])
                );
                Ok(vec![self.activity(item)])
            }
            Some("commands_changed") => {
                self.rich.caps.commands = frame["commands"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|c| c["isTerminalOnly"] != true)
                    .filter_map(|c| c["name"].as_str().map(str::to_owned))
                    .collect();
                self.claude_options();
                Ok(vec![self.snapshot()])
            }
            Some("background_tasks_changed") => {
                let mut previous = std::mem::take(&mut self.rich.claude_background);
                let mut events = vec![];
                for row in frame["tasks"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|r| r["ambient"] != true)
                {
                    let id = string(row, "task_id")?;
                    previous.remove(id);
                    self.rich.claude_background.insert(id.into());
                    events.extend(self.claude_task(row, true)?);
                }
                for id in previous {
                    let key = self.claude_task_key(&id);
                    if let Some(mut item) = self.rich.items.get(&key).cloned()
                        && item.status == "background"
                    {
                        item.actions.clear();
                        item.status = "no longer listed".into();
                        events.push(self.activity(item));
                    }
                }
                Ok(events)
            }
            Some("task_started" | "task_updated" | "task_progress" | "task_notification") => {
                self.claude_task(frame, false)
            }
            _ => Ok(vec![]),
        }
    }
}
