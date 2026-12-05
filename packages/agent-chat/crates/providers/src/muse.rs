use agent_chat_core::{ActivityKind, ChatEvent, ControlAction};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::{
    Choice,
    questions::Source,
    rich::{bounded, choice, display, option, rich},
    wire::{Effect, NativeRequest, Wire, send, string, text},
};

impl Wire {
    pub(super) fn muse_result(&mut self, method: &str, result: &Value) -> Result<Vec<Effect>> {
        Ok(match method {
            "initialize" => {
                let cmd = Uuid::now_v7();
                self.rich.caps.fork = result["sessionDurability"] == "durable";
                self.rich.caps.steer = true;
                self.rich.caps.compact = true;
                self.rich.caps.attachments = vec!["text/*".into(), "image/*".into()];
                let (method, mut params) = if let Some(id) = self.resume.clone() {
                    if let Some(turn) = &self.rich.fork_turn {
                        ensure!(self.rich.caps.fork, "this Muse host cannot persist a fork");
                        (
                            "session/fork",
                            json!({"commandId":cmd,"sessionId":id,"cutPoint":{"lastTurnId":turn},"excludeItems":true}),
                        )
                    } else {
                        (
                            "session/resume",
                            json!({"commandId":cmd,"sessionId":id,"excludeItems":true}),
                        )
                    }
                } else {
                    (
                        "session/start",
                        json!({"workspaceRoot":self.cwd,"commandId":cmd,"approvalMode":self.mode.as_deref().unwrap_or("onRequest")}),
                    )
                };
                if let Some(model) = &self.model {
                    params["modelId"] = json!(model);
                }
                let open = self.rpc(method, params);
                vec![send(json!({"jsonrpc":"2.0","method":"initialized"})), open]
            }
            "session/start" | "session/resume" | "session/fork" => {
                let s = &result["session"];
                if method == "session/fork" {
                    ensure!(
                        s["sessionId"].as_str() != self.resume.as_deref()
                            && s["forkedFrom"]["sessionId"].as_str() == self.resume.as_deref()
                            && s["forkedFrom"]["cutExplicit"] == true,
                        "Muse failed to confirm a durable explicit fork"
                    );
                }
                self.model = s["modelId"].as_str().map(str::to_owned);
                self.mode = s["approvalMode"]["mode"].as_str().map(str::to_owned);
                self.muse_options();
                self.session = string(&result["session"], "sessionId")?.into();
                vec![self.snapshot(), self.rpc("model/list", json!({}))]
            }
            "model/list" => {
                let rows = result["models"]
                    .as_array()
                    .context("Muse model catalog omitted models")?;
                self.models = rows
                    .iter()
                    .filter_map(|r| r["modelId"].as_str().map(str::to_owned))
                    .collect();
                self.rich.native_models = rows.clone();
                self.muse_options();
                let mut events = vec![self.capabilities_legacy(), self.snapshot()];
                if !self.ready {
                    events.extend(self.mark_ready(&self.session.clone()));
                }
                events
            }
            _ => vec![],
        })
    }
    fn muse_options(&mut self) {
        self.rich.caps.options.clear();
        if let Some(current) = &self.mode {
            self.modes = ["onRequest", "promptUnmatched", "denyUnmatched", "allowAll"]
                .map(str::to_owned)
                .into();
            self.rich.caps.options.push(option(
                "mode",
                "Approval mode",
                current,
                self.modes.iter().map(|mode| choice(mode, mode)).collect(),
            ));
        }
        let rows = &self.rich.native_models;
        let model = self.model.as_deref().unwrap_or("");
        if !rows.is_empty() {
            self.rich.caps.options.push(option(
                "model",
                "Model",
                model,
                rows.iter()
                    .filter_map(|r| {
                        let id = r["modelId"].as_str()?;
                        Some(choice(id, r["displayLabel"].as_str().unwrap_or(id)))
                    })
                    .collect(),
            ));
        }
        if let Some(row) = rows.iter().find(|r| r["modelId"] == model)
            && let Some(tiers) = row["variants"].as_array()
        {
            self.rich.caps.options.push(option(
                "effort",
                "Reasoning effort",
                self.rich
                    .effort
                    .as_deref()
                    .or_else(|| row["defaultReasoningEffort"].as_str())
                    .unwrap_or(""),
                tiers
                    .iter()
                    .filter_map(|v| v.as_str().map(|s| choice(s, s)))
                    .collect(),
            ));
        }
    }
    pub(super) fn muse_control(
        &mut self,
        id: String,
        action: ControlAction,
    ) -> Result<Vec<Effect>> {
        let mut p = json!({"sessionId":self.session,"commandId":Uuid::now_v7()});
        let method = match &action {
            ControlAction::SetOption { id, value } if id == "mode" => {
                p["mode"] = json!(value);
                "session/setApprovalMode"
            }
            ControlAction::SetOption { id, value } if id == "model" => {
                p["model"] = json!({"modelId":value});
                "session/setModel"
            }
            ControlAction::SetOption { id, value } if id == "effort" => {
                p["reasoningEffort"] = json!(value);
                "session/setReasoningEffort"
            }
            ControlAction::Compact => {
                self.active = true;
                self.rich.compact_id = Some(id.clone());
                "session/compact"
            }
            ControlAction::Task { id, operation } => {
                p["taskId"] = json!(self.rich.task_keys.get(id).context("unknown task")?);
                match operation.as_str() {
                    "stop" => "task/stop",
                    "background" => "task/background",
                    _ => anyhow::bail!("unsupported task operation"),
                }
            }
            _ => anyhow::bail!("unsupported Muse control"),
        };
        Ok(vec![self.control_rpc(id, Some(action), method, p)])
    }
    pub(super) fn muse_activity(&mut self, item: &Value) -> Result<Vec<Effect>> {
        let tag = string(item, "kind")?;
        let kind = match tag {
            "toolCall" if item["commandText"].is_string() || item["tool"] == "bash" => {
                ActivityKind::Command
            }
            "toolCall" | "webSearch" | "hookRun" => ActivityKind::Tool,
            "userShell" | "backgroundTerminalCompletion" | "monitorFeed" => ActivityKind::Command,
            "reasoning" => ActivityKind::Thought,
            "subagent" | "reminderChild" | "workflow" | "subagentInput" | "subagentResult"
            | "sideChat" | "peerMessage" => ActivityKind::Agent,
            "compaction" => ActivityKind::Compaction,
            _ => return Ok(vec![]),
        };
        let id = string(item, "itemId")?;
        let mut row = self.item(id.into(), kind, tag);
        if matches!(tag, "subagent" | "reminderChild") {
            row.work = Some(agent_chat_core::WorkKind::Child);
        }
        if kind == ActivityKind::Command && item["background"] == true {
            row.work = Some(agent_chat_core::WorkKind::BackgroundCommand);
        }
        row.waiting_on_work = item["parentSubagentId"].is_null()
            && (item["backgroundTarget"]["foregroundWaitActive"] == true
                || (tag == "reminderChild" && item["blocking"] == true));
        row.title = ["bashTitle", "tool", "label", "agentPath"]
            .iter()
            .find_map(|k| item[k].as_str())
            .unwrap_or(tag)
            .into();
        row.status = item["status"].as_str().unwrap_or("").into();
        row.parent_id = item["parentSubagentId"].as_str().map(str::to_owned);
        row.turn_id = item["turnId"].as_str().map(str::to_owned);
        row.body = bounded(
            &[
                "args",
                "commandText",
                "objective",
                "summary",
                "finalSummary",
                "text",
                "visibleOutput",
                "result",
                "reason",
                "tokensBefore",
                "tokensAfter",
            ]
            .iter()
            .filter_map(|k| item.get(k).filter(|v| !v.is_null()).map(display))
            .collect::<Vec<_>>()
            .join("\n"),
        );
        row.actions.clear();
        if let Some(task) = item["taskId"]
            .as_str()
            .or_else(|| item["backgroundTarget"]["toolCallId"].as_str())
        {
            self.rich.task_keys.insert(id.into(), task.into());
            if item["stopAvailable"] == true {
                row.actions.push("stop".into());
            }
            if item["backgroundTarget"]["manualReleaseAdmissible"] == true {
                row.actions.push("background".into());
            }
        }
        Ok(vec![self.activity(row)])
    }

    fn muse_approval(&mut self, p: &Value) -> Result<Vec<Effect>> {
        let native = NativeRequest::MuseApproval(string(p, "approvalId")?.into());
        let mut effects = self.withdraw(&native);
        let rows = p["availableChoices"]
            .as_array()
            .context("missing Muse approval options")?;
        if rows.is_empty()
            || matches!(
                p["change"]["kind"].as_str(),
                Some("resolving" | "alreadyTerminal")
            )
        {
            return Ok(effects);
        }
        let mut options = Vec::with_capacity(rows.len());
        for choice in rows {
            let key = string(choice, "choiceId")?;
            let params = json!({"sessionId":p["sessionId"],"commandId":Uuid::now_v7(),"approvalId":p["approvalId"],"requirementId":p["currentRequirementId"],"choiceId":key});
            options.push((
                Choice {
                    id: key.into(),
                    label: string(choice, "label")?.into(),
                },
                vec![Effect::Rpc {
                    method: "approval/decide",
                    params,
                }],
            ));
        }
        let title = match p["toolName"].as_str() {
            Some(tool) => format!("{tool}\n{}", p["rawArgs"].as_str().unwrap_or_default()),
            None => format!("Tool permission\n{}", p["subject"]),
        };
        let kind = match p["toolName"].as_str() {
            Some("bash" | "Bash" | "shell") => agent_chat_core::RequestKind::ApproveCommand,
            _ => agent_chat_core::RequestKind::ApproveAction,
        };
        effects.extend(self.offer(native, kind, title, options, None)?);
        Ok(effects)
    }

    pub(super) fn muse_event(
        &mut self,
        method: &str,
        p: &Value,
        id: Option<&Value>,
    ) -> Result<Vec<Effect>> {
        if self.ready && p["sessionId"].as_str().is_some_and(|s| s != self.session) {
            return Ok(id
                .map(|id| self.unsupported(id, method))
                .into_iter()
                .collect());
        }
        if let Some(id) = id {
            let mut effects = vec![self.response(id, json!({}))];
            match method {
                "approval/request" => effects.extend(self.muse_approval(p)?),
                "userInput/request" => effects.extend(self.questions(
                    Source::Muse(string(p, "userInputId")?.into()),
                    &p["questions"],
                )?),
                _ => return Ok(vec![self.unsupported(id, method)]),
            }
            return Ok(effects);
        }
        if !self.ready {
            return Ok(vec![]);
        }
        match method {
            "turn/started" if self.rich.compact_id.is_none() => {
                let id = string(p, "turnId")?.to_owned();
                self.turn = Some(id.clone());
                Ok(vec![rich(ChatEvent::ProviderTurn { id })])
            }
            "session/contextUsage" => Ok(p["usedTokens"]
                .as_u64()
                .map(|used| {
                    rich(ChatEvent::Context {
                        used,
                        capacity: p["windowTokens"].as_u64(),
                    })
                })
                .into_iter()
                .collect()),
            "session/modelChanged" | "session/reasoningEffortChanged" => {
                if let Some(s) = p["modelId"].as_str() {
                    self.model = Some(s.into());
                }
                if let Some(s) = p["reasoningEffort"].as_str() {
                    self.rich.effort = Some(s.into());
                }
                self.muse_options();
                Ok(vec![self.snapshot()])
            }
            "session/approvalModeChanged" => {
                self.mode = Some(string(p, "mode")?.into());
                self.muse_options();
                Ok(vec![self.capabilities_legacy(), self.snapshot()])
            }
            "turn/foregroundCompleted" => {
                let turn = string(p, "turnId")?;
                let members = p["blockingAgents"]
                    .as_array()
                    .context("Muse omitted blocking agents")?;
                let mut row = self.item(
                    format!("foreground:{turn}"),
                    ActivityKind::Agent,
                    "Waiting on agents",
                );
                row.waiting_on_work = true;
                row.status = "running".into();
                row.turn_id = Some(turn.into());
                row.body = members
                    .iter()
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>()
                    .join(", ");
                Ok(vec![self.activity(row)])
            }
            "session/todoListChanged" => {
                let mut row = self.item("todo".into(), ActivityKind::Plan, "Plan");
                row.body = bounded(
                    &p["items"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .map(|v| format!("{}  {}", display(&v["status"]), display(&v["text"])))
                        .collect::<Vec<_>>()
                        .join("\n"),
                );
                Ok(vec![self.activity(row)])
            }
            "approval/resolved" => Ok(self.withdraw(&NativeRequest::MuseApproval(
                string(p, "approvalId")?.into(),
            ))),
            "userInput/settled" => {
                Ok(self.withdraw(&NativeRequest::MuseInput(string(p, "userInputId")?.into())))
            }
            "approval/updated" => self.muse_approval(p),
            "item/started" => {
                let item = &p["item"];
                match item["kind"].as_str() {
                    Some("agentMessage") => {
                        self.assistant_items
                            .insert(string(item, "itemId")?.into(), String::new());
                        Ok(vec![])
                    }
                    _ => self.muse_activity(item),
                }
            }
            "item/delta" => {
                if let Some(accum) = self.assistant_items.get_mut(string(p, "itemId")?)
                    && p["field"].as_str().unwrap_or("text") == "text"
                {
                    let delta = string(p, "delta")?;
                    accum.push_str(delta);
                    Ok(vec![text(delta)])
                } else if let Some(mut row) = self.rich.items.get(string(p, "itemId")?).cloned() {
                    row.body = bounded(&(row.body + string(p, "delta")?));
                    Ok(vec![self.activity(row)])
                } else {
                    Ok(vec![])
                }
            }
            "item/updated" | "item/completed" if p["item"]["kind"] != "agentMessage" => {
                let item = &p["item"];
                let mut events = self.muse_activity(item)?;
                if method == "item/completed"
                    && item["kind"] == "compaction"
                    && self.rich.compact_id.is_some()
                {
                    let error = (item["outcome"] == "failed").then(|| display(&item["reason"]));
                    events.extend(self.compact_event(Some(error)));
                }
                Ok(events)
            }
            "item/completed" if p["item"]["kind"] == "agentMessage" => {
                let item = &p["item"];
                let prefix = self
                    .assistant_items
                    .remove(string(item, "itemId")?)
                    .unwrap_or_default();
                let full = string(item, "text")?;
                // The final snapshot can be truncated by MSP after a long stream.
                let tail = if item["truncated"] == true && prefix.starts_with(full) {
                    ""
                } else {
                    full.strip_prefix(&prefix)
                        .context("Muse final message disagrees with streamed text")?
                };
                Ok(if tail.is_empty() {
                    vec![]
                } else {
                    vec![text(tail)]
                })
            }
            "turn/completed" => {
                let error = (p["terminal"] == "failed").then(|| {
                    p["error"]["message"]
                        .as_str()
                        .or_else(|| p["reason"].as_str())
                        .unwrap_or("Muse Code turn failed")
                        .into()
                });
                if self.rich.compact_id.is_some() {
                    Ok(vec![])
                } else {
                    let mut events = Vec::new();
                    if let Some(turn) = p["turnId"].as_str()
                        && let Some(mut row) =
                            self.rich.items.get(&format!("foreground:{turn}")).cloned()
                    {
                        row.status = "completed".into();
                        events.push(self.activity(row));
                    }
                    events.extend(self.finish(error));
                    Ok(events)
                }
            }
            "view/gap" => anyhow::bail!("Muse reported a gap in this session's event stream"),
            _ => Ok(vec![]),
        }
    }
}
