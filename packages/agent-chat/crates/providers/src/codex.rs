use agent_chat_core::{ActivityKind, ChatEvent, ControlAction};
use anyhow::{Context, Result};
use serde_json::{Value, json};

use crate::{
    Choice, Command,
    questions::Source,
    rich::{bounded, choice, display, option, rich},
    wire::{Effect, Wire, send, string, text},
};

impl Wire {
    pub(super) fn codex_result(&mut self, method: &str, result: &Value) -> Result<Vec<Effect>> {
        match method {
            "initialize" => {
                let mut p = json!({"cwd":self.cwd});
                if self.resume.is_none() {
                    p["approvalPolicy"] = json!("on-request");
                    p["approvalsReviewer"] = json!("user");
                    p["sandbox"] = json!("workspace-write");
                }
                if let Some(model) = &self.model {
                    p["model"] = json!(model);
                }
                let action = if let Some(session) = &self.resume {
                    p["threadId"] = json!(session);
                    if let Some(turn) = &self.rich.fork_turn {
                        p["lastTurnId"] = json!(turn);
                        "thread/fork"
                    } else {
                        "thread/resume"
                    }
                } else {
                    "thread/start"
                };
                Ok(vec![
                    send(json!({"method":"initialized"})),
                    self.rpc(action, p),
                ])
            }
            "thread/start" | "thread/resume" | "thread/fork" => {
                self.model = result["model"].as_str().map(str::to_owned);
                self.rich.effort = result["reasoningEffort"].as_str().map(str::to_owned);
                self.rich.caps.compact = true;
                self.rich.caps.steer = true;
                self.rich.caps.fork = true;
                self.rich.caps.mcp = true;
                self.session = string(&result["thread"], "id")?.into();
                self.track_codex_policy(result);
                if method == "thread/fork" {
                    anyhow::ensure!(
                        self.resume.as_deref() != Some(self.session.as_str()),
                        "Codex fork reused the source thread"
                    );
                    if result["thread"]["turns"]
                        .as_array()
                        .is_none_or(Vec::is_empty)
                    {
                        return Ok(vec![self.rpc(
                            "thread/read",
                            json!({"threadId":self.session,"includeTurns":true}),
                        )]);
                    }
                    self.verify_codex_fork(&result["thread"])?;
                }
                Ok(self.discover_codex_settings())
            }
            "thread/read" if self.rich.fork_turn.is_some() && !self.ready => {
                self.verify_codex_fork(&result["thread"])?;
                Ok(self.discover_codex_settings())
            }
            "configRequirements/read" => {
                if let Some(requirements) = result.get("requirements") {
                    self.rich.codex_requirements = Some(requirements.clone());
                }
                self.codex_options();
                Ok(vec![self.snapshot()])
            }
            "thread/backgroundTerminals/list" => self.terminal_page(result),
            "permissionProfile/list" => {
                for profile in result["data"]
                    .as_array()
                    .context("missing permission profiles")?
                {
                    if profile["allowed"] == true {
                        let id = string(profile, "id")?;
                        self.rich.codex_profiles.push(choice(id, id));
                    }
                }
                if let Some(next) = result["nextCursor"].as_str() {
                    return Ok(vec![self.rpc(
                        "permissionProfile/list",
                        json!({"cwd":self.cwd,"cursor":next}),
                    )]);
                }
                self.codex_options();
                Ok(vec![self.snapshot()])
            }
            "collaborationMode/list" => {
                self.rich.native_modes = result["data"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|r| {
                        let mode = r["mode"].as_str()?;
                        Some(choice(mode, r["name"].as_str().unwrap_or(mode)))
                    })
                    .collect();
                self.modes = self
                    .rich
                    .native_modes
                    .iter()
                    .map(|m| m.id.clone())
                    .collect();
                self.codex_options();
                let mut effects = vec![self.capabilities_legacy(), self.snapshot()];
                if !self.ready
                    && let Some(requested) = self.rich.codex_requested_mode.clone()
                {
                    anyhow::ensure!(
                        self.modes.contains(&requested),
                        "requested collaboration mode is unavailable"
                    );
                    effects.push(self.rpc("thread/settings/update",json!({"threadId":self.session,"collaborationMode":{"mode":requested,"settings":{"model":self.model,"reasoning_effort":self.rich.effort,"developer_instructions":null}}})));
                }
                Ok(effects)
            }
            "thread/settings/update" => {
                self.rich.codex_settings = true;
                self.codex_options();
                Ok(vec![self.snapshot()])
            }
            "model/list" => {
                let rows = result["data"]
                    .as_array()
                    .context("Codex model catalog omitted data")?;
                self.rich.native_models.extend(rows.iter().cloned());
                self.models.extend(
                    rows.iter()
                        .filter_map(|r| r["model"].as_str().map(str::to_owned)),
                );
                if let Some(next) = result["nextCursor"].as_str() {
                    return Ok(vec![self.rpc("model/list", json!({"cursor":next}))]);
                }
                self.codex_options();
                Ok(vec![self.capabilities_legacy(), self.snapshot()])
            }
            "turn/start" if self.active => self.track_codex_turn(&result["turn"]),
            _ => Ok(vec![]),
        }
    }
    fn discover_codex_settings(&mut self) -> Vec<Effect> {
        self.rich.codex_discovering = true;
        self.rich.codex_requested_mode = self.mode.clone();
        let mut effects = vec![
            self.rpc("model/list", json!({})),
            self.rpc("collaborationMode/list", json!({})),
        ];
        if !self.rich.codex_policy.is_null() {
            effects.push(self.rpc("configRequirements/read", json!({})));
        }
        if self
            .rich
            .codex_policy
            .get("activePermissionProfile")
            .is_some()
        {
            effects.push(self.rpc("permissionProfile/list", json!({"cwd":self.cwd})));
        }
        if self.rich.codex_requested_mode.is_none() {
            // An empty update probes the experimental control without changing a setting.
            effects.push(self.rpc("thread/settings/update", json!({"threadId":self.session})));
        }
        effects
    }
    fn verify_codex_fork(&self, thread: &Value) -> Result<()> {
        let source = self.resume.as_deref().context("missing source thread")?;
        let expected = self
            .rich
            .fork_turn
            .as_deref()
            .context("missing fork boundary")?;
        anyhow::ensure!(
            thread["id"] == self.session
                && thread["forkedFromId"]
                    .as_str()
                    .is_none_or(|id| id == source),
            "Codex returned a different fork"
        );
        let last = thread["turns"]
            .as_array()
            .and_then(|v| v.last())
            .context("Codex did not confirm the forked history")?;
        anyhow::ensure!(
            last["id"] == expected && last["status"] != "inProgress",
            "Codex did not fork at the requested completed turn"
        );
        Ok(())
    }

    fn track_codex_turn(&mut self, turn: &Value) -> Result<Vec<Effect>> {
        let id = string(turn, "id")?.to_owned();
        if self.turn.as_ref() == Some(&id) {
            return Ok(vec![]);
        }
        self.turn = Some(id.clone());
        let mut events = vec![rich(ChatEvent::ProviderTurn { id })];
        if std::mem::take(&mut self.waiting_cancel) {
            events.extend(self.command(Command::Cancel)?);
        }
        Ok(events)
    }

    fn track_codex_policy(&mut self, settings: &Value) {
        for key in [
            "approvalPolicy",
            "approvalsReviewer",
            "sandboxPolicy",
            "activePermissionProfile",
        ] {
            let value = settings.get(key).or_else(|| {
                (key == "sandboxPolicy")
                    .then(|| settings.get("sandbox"))
                    .flatten()
            });
            if let Some(v) = value {
                self.rich.codex_policy[key] = v.clone();
            }
        }
    }

    fn codex_options(&mut self) {
        let caps = &mut self.rich.caps;
        caps.options.clear();
        caps.attachments = vec!["text/*".into()];
        let model = self.model.as_deref().unwrap_or("");
        if !self.rich.native_models.is_empty() {
            caps.options.push(option(
                "model",
                "Model",
                model,
                self.rich
                    .native_models
                    .iter()
                    .filter_map(|r| {
                        let id = r["model"].as_str()?;
                        Some(choice(id, r["displayName"].as_str().unwrap_or(id)))
                    })
                    .collect(),
            ));
        }
        if let Some(row) = self
            .rich
            .native_models
            .iter()
            .find(|r| r["model"] == model || r["id"] == model)
        {
            let choices: Vec<_> = row["supportedReasoningEfforts"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|r| {
                    let id = r["reasoningEffort"].as_str()?;
                    Some(choice(id, id))
                })
                .collect();
            if !choices.is_empty() {
                caps.options.push(option(
                    "effort",
                    "Reasoning effort",
                    self.rich
                        .effort
                        .as_deref()
                        .or_else(|| row["defaultReasoningEffort"].as_str())
                        .unwrap_or(""),
                    choices,
                ));
            }
            for v in row["inputModalities"].as_array().into_iter().flatten() {
                if matches!(v.as_str(), Some("image" | "audio")) {
                    caps.attachments.push(format!("{}/*", display(v)));
                }
            }
        }
        if !self.rich.native_modes.is_empty() {
            caps.options.push(option(
                "mode",
                "Collaboration mode",
                self.mode.as_deref().unwrap_or(""),
                self.rich.native_modes.clone(),
            ));
        }
        if let Some(requirements) = &self.rich.codex_requirements {
            if !self.rich.codex_profiles.is_empty() {
                caps.options.push(option(
                    "permissions",
                    "Permission profile",
                    self.rich.codex_policy["activePermissionProfile"]["id"]
                        .as_str()
                        .unwrap_or(""),
                    self.rich.codex_profiles.clone(),
                ));
            }
            for (key, label, restriction, values) in [
                (
                    "approvalPolicy",
                    "Approval policy",
                    "allowedApprovalPolicies",
                    &["untrusted", "on-request", "never"][..],
                ),
                (
                    "approvalsReviewer",
                    "Approval reviewer",
                    "allowedApprovalsReviewers",
                    &["user", "auto_review", "guardian_subagent"][..],
                ),
                (
                    "sandboxPolicy",
                    "Sandbox",
                    "allowedSandboxModes",
                    &["read-only", "workspace-write", "danger-full-access"][..],
                ),
            ] {
                let native = &self.rich.codex_policy[key];
                let current = if key == "sandboxPolicy" {
                    match native["type"].as_str() {
                        Some("readOnly") => Some("read-only"),
                        Some("workspaceWrite") => Some("workspace-write"),
                        Some("dangerFullAccess") => Some("danger-full-access"),
                        _ => None,
                    }
                } else {
                    native.as_str()
                };
                let Some(current) = current else { continue };
                let choices = values
                    .iter()
                    .filter(|id| {
                        requirements[restriction].as_array().is_none_or(|allowed| {
                            allowed.iter().any(|value| value.as_str() == Some(**id))
                        })
                    })
                    .map(|v| choice(v, v))
                    .collect();
                caps.options.push(option(key, label, current, choices));
            }
        }
        if !self.rich.codex_settings {
            caps.options.clear();
        }
    }
    pub(super) fn codex_control(
        &mut self,
        id: String,
        action: ControlAction,
    ) -> Result<Vec<Effect>> {
        let (method, p) = match &action {
            ControlAction::SetOption { id, value } => {
                let mut p = json!({"threadId":self.session});
                match id.as_str() {
                    "model" | "effort" => p[id] = json!(value),
                    "approvalPolicy" | "approvalsReviewer" | "permissions" => p[id] = json!(value),
                    "sandboxPolicy" => {
                        p[id] = json!({"type":match value.as_str() {
                            "read-only" => "readOnly", "workspace-write" => "workspaceWrite",
                            "danger-full-access" => "dangerFullAccess", _ => anyhow::bail!("unsupported sandbox mode")
                        }})
                    }
                    "mode" => {
                        p["collaborationMode"] = json!({"mode":value,"settings":{"model":self.model.as_deref().context("unknown active model")?,"reasoning_effort":self.rich.effort,"developer_instructions":null}})
                    }
                    _ => anyhow::bail!("unsupported Codex setting"),
                }
                ("thread/settings/update", p)
            }
            ControlAction::Compact => {
                self.active = true;
                self.rich.compact_id = Some(id.clone());
                ("thread/compact/start", json!({"threadId":self.session}))
            }
            ControlAction::InspectMcp => ("mcpServerStatus/list", json!({"threadId":self.session})),
            ControlAction::Task { id, operation } if operation == "stop" => (
                "thread/backgroundTerminals/terminate",
                json!({"threadId":self.session,
                    "processId":self.rich.task_keys.get(id).context("unknown terminal")?}),
            ),
            ControlAction::Task { .. } => anyhow::bail!("unavailable Codex task operation"),
        };
        Ok(vec![self.control_rpc(id, Some(action), method, p)])
    }
    pub(super) fn codex_control_result(
        &mut self,
        id: &str,
        action: &Option<ControlAction>,
        result: &Value,
    ) -> Result<Vec<Effect>> {
        Ok(match action {
            Some(ControlAction::Task { .. }) => self.refresh_terminals(),
            Some(ControlAction::SetOption { id, value }) => {
                match id.as_str() {
                    "model" => self.model = Some(value.clone()),
                    "effort" => self.rich.effort = Some(value.clone()),
                    "mode" => self.mode = Some(value.clone()),
                    "approvalPolicy" | "approvalsReviewer" => {
                        self.rich.codex_policy[id] = json!(value)
                    }
                    "permissions" => {
                        self.rich.codex_policy["activePermissionProfile"] = json!({"id":value})
                    }
                    "sandboxPolicy" => {
                        self.rich.codex_policy[id] = json!({"type":match value.as_str() {
                            "read-only" => "readOnly", "workspace-write" => "workspaceWrite",
                            "danger-full-access" => "dangerFullAccess", _ => anyhow::bail!("unsupported sandbox mode")
                        }});
                    }
                    _ => {}
                }
                self.codex_options();
                vec![self.snapshot()]
            }
            Some(ControlAction::InspectMcp) => {
                let page = result["data"]
                    .as_array()
                    .context("missing Codex MCP rows")?;
                let next = result["nextCursor"].as_str();
                let append = self.rich.mcp_paging;
                let inventory = self.mcp_inventory(page, append);
                self.rich.mcp_paging = next.is_some();
                if let Some(cursor) = next {
                    vec![self.control_rpc(
                        id.into(),
                        action.clone(),
                        "mcpServerStatus/list",
                        json!({"threadId":self.session,"cursor":cursor}),
                    )]
                } else {
                    vec![inventory]
                }
            }
            _ => vec![],
        })
    }

    fn codex_decisions(&self, request_id: &Value, params: &Value) -> crate::wire::Menu {
        let decisions = if let Some(list) = params["availableDecisions"].as_array() {
            list.clone()
        } else {
            let mut list = vec![
                json!("accept"),
                json!("acceptForSession"),
                json!("decline"),
                json!("cancel"),
            ];
            if let Some(amendment) = params["proposedExecpolicyAmendment"].as_array() {
                list.push(
                    json!({"acceptWithExecpolicyAmendment":{"execpolicy_amendment":amendment}}),
                );
            }
            for rule in params["proposedNetworkPolicyAmendments"]
                .as_array()
                .into_iter()
                .flatten()
            {
                list.push(json!({"applyNetworkPolicyAmendment":{"network_policy_amendment":rule}}));
            }
            list
        };
        decisions
            .into_iter()
            .enumerate()
            .map(|(index, decision)| {
                let id = decision
                    .as_str()
                    .map_or_else(|| format!("policy-{index}"), str::to_owned);
                let label = match decision.as_str() {
                    Some("accept") => "Allow once".into(),
                    Some("acceptForSession") => "Allow matching requests for this session".into(),
                    Some("decline") => "Deny".into(),
                    Some("cancel") => "Cancel turn".into(),
                    Some(unknown) => unknown.into(),
                    None if decision.get("acceptWithExecpolicyAmendment").is_some() => format!(
                        "Always allow commands with prefix {}",
                        decision["acceptWithExecpolicyAmendment"]["execpolicy_amendment"]
                    ),
                    None if decision.get("applyNetworkPolicyAmendment").is_some() => format!(
                        "Save network rule {}",
                        decision["applyNetworkPolicyAmendment"]["network_policy_amendment"]
                    ),
                    None => decision.to_string(),
                };
                (
                    Choice { id, label },
                    vec![self.response(request_id, json!({"decision":decision}))],
                )
            })
            .collect()
    }

    pub(super) fn codex_event(
        &mut self,
        method: &str,
        p: &Value,
        id: Option<&Value>,
    ) -> Result<Vec<Effect>> {
        if let Some(id) = id {
            if let Some(thread) = p["threadId"].as_str()
                && thread != self.session
            {
                return Ok(vec![self.unsupported(id, method)]);
            }
            return match method {
                "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => {
                    use agent_chat_core::RequestKind;
                    let network = p["networkApprovalContext"].as_object();
                    let (action, kind) = match (network, method) {
                        (Some(_), _) => ("Allow network access", RequestKind::ApproveAction),
                        (None, "item/commandExecution/requestApproval") => {
                            ("Run command", RequestKind::ApproveCommand)
                        }
                        _ => ("Allow file changes", RequestKind::ApproveAction),
                    };
                    let mut detail = vec![action.to_owned()];
                    if let Some(network) = network {
                        if let Some(host) = network.get("host").and_then(Value::as_str) {
                            detail.push(format!("Destination: {host}"));
                        }
                        if let Some(protocol) = network.get("protocol").and_then(Value::as_str) {
                            detail.push(format!("Protocol: {protocol}"));
                        }
                        if let Some(port) = network.get("port").and_then(Value::as_u64) {
                            detail.push(format!("Port: {port}"));
                        }
                    }
                    for (key, label) in [
                        ("command", "Command"),
                        ("cwd", "Working directory"),
                        ("grantRoot", "Requested folder"),
                        ("reason", "Reason"),
                    ] {
                        if let Some(value) = p[key].as_str().filter(|value| !value.is_empty()) {
                            detail.push(format!("{label}: {value}"));
                        }
                    }
                    let options = self.codex_decisions(id, p);
                    self.offer(
                        crate::wire::NativeRequest::Rpc(id.clone()),
                        kind,
                        detail.join("\n"),
                        options,
                        None,
                    )
                }
                "item/permissions/requestApproval" => {
                    let permissions = &p["permissions"];
                    let title = format!(
                        "{}\n{}",
                        p["reason"]
                            .as_str()
                            .unwrap_or("Grant permissions for this turn?"),
                        permissions
                    );
                    let options = [
                        ("allow", "Allow this turn", permissions.clone()),
                        ("deny", "Deny", json!({})),
                    ]
                    .into_iter()
                    .map(|(key, label, grant)| {
                        (
                            Choice {
                                id: key.into(),
                                label: label.into(),
                            },
                            vec![self.response(id, json!({"permissions":grant,"scope":"turn"}))],
                        )
                    })
                    .collect();
                    self.offer(
                        crate::wire::NativeRequest::Rpc(id.clone()),
                        agent_chat_core::RequestKind::ApproveAction,
                        title,
                        options,
                        None,
                    )
                }
                "item/tool/requestUserInput" => {
                    self.questions(Source::Codex(id.clone()), &p["questions"])
                }
                _ => Ok(vec![self.unsupported(id, method)]),
            };
        }
        if (!self.ready && !(self.rich.codex_discovering && method == "thread/settings/updated"))
            || p["threadId"]
                .as_str()
                .is_some_and(|thread| thread != self.session)
        {
            return Ok(vec![]);
        }
        match method {
            "account/rateLimits/updated" => Ok(vec![Effect::Emit(crate::Event::UsageChanged)]),
            "thread/settings/updated" => {
                let s = &p["threadSettings"];
                self.track_codex_policy(s);
                if let Some(model) = s["model"].as_str() {
                    self.model = Some(model.into());
                }
                if let Some(e) = s["effort"].as_str() {
                    self.rich.effort = Some(e.into());
                }
                if let Some(m) = s["collaborationMode"]["mode"].as_str() {
                    self.mode = Some(m.into());
                }
                self.codex_options();
                Ok(vec![self.snapshot()])
            }
            "thread/tokenUsage/updated" => {
                let usage = &p["tokenUsage"];
                Ok(usage["last"]["totalTokens"]
                    .as_u64()
                    .map(|used| {
                        rich(ChatEvent::Context {
                            used,
                            capacity: usage["modelContextWindow"].as_u64(),
                        })
                    })
                    .into_iter()
                    .collect())
            }
            "turn/plan/updated" => {
                let mut item = self.item(
                    format!("plan:{}", string(p, "turnId")?),
                    ActivityKind::Plan,
                    "Plan",
                );
                let steps = p["plan"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|v| format!("{}  {}", display(&v["status"]), display(&v["step"])))
                    .collect::<Vec<_>>()
                    .join("\n");
                item.body = bounded(format!("{}\n{steps}", display(&p["explanation"])).trim());
                Ok(vec![self.activity(item)])
            }
            "turn/diff/updated" => {
                let turn = string(p, "turnId")?;
                let mut item = self.item(
                    format!("turn-diff:{turn}"),
                    ActivityKind::Tool,
                    "Turn changes",
                );
                item.turn_id = Some(turn.into());
                item.turn_patch = Some(bounded(string(p, "diff")?));
                item.status = "completed".into();
                Ok(vec![self.activity(item)])
            }
            "item/commandExecution/outputDelta"
            | "item/fileChange/outputDelta"
            | "item/mcpToolCall/progress"
            | "item/plan/delta"
            | "item/reasoning/summaryTextDelta" => {
                let id = string(p, "itemId")?.into();
                let (kind, title) = match method {
                    "item/commandExecution/outputDelta" => (ActivityKind::Command, "Command"),
                    "item/mcpToolCall/progress" => (ActivityKind::Mcp, "MCP tool"),
                    "item/plan/delta" => (ActivityKind::Plan, "Plan"),
                    "item/reasoning/summaryTextDelta" => {
                        (ActivityKind::Thought, "Reasoning summary")
                    }
                    _ => (ActivityKind::Tool, "File change"),
                };
                let mut item = self.item(id, kind, title);
                if let Some(s) = p["delta"].as_str().or_else(|| p["message"].as_str()) {
                    item.body = bounded(&(item.body + s));
                }
                Ok(vec![self.activity(item)])
            }
            "serverRequest/resolved" => {
                let id = p
                    .get("requestId")
                    .context("Codex resolution omitted its request ID")?;
                Ok(self.withdraw(&crate::wire::NativeRequest::Rpc(id.clone())))
            }
            "turn/started" if self.rich.compact_id.is_some() => {
                self.turn = Some(string(&p["turn"], "id")?.into());
                Ok(vec![])
            }
            "turn/started" => self.track_codex_turn(&p["turn"]),
            "item/agentMessage/delta" => {
                let delta = string(p, "delta")?;
                self.assistant_items
                    .entry(string(p, "itemId")?.into())
                    .or_default()
                    .push_str(delta);
                Ok(vec![text(delta)])
            }
            "item/completed" | "item/started" => {
                let item = &p["item"];
                let kind = string(item, "type")?;
                match (method, kind) {
                    ("item/completed", "agentMessage") => {
                        let complete = string(item, "text")?;
                        let prefix = self
                            .assistant_items
                            .remove(string(item, "id")?)
                            .unwrap_or_default();
                        let remainder = complete
                            .strip_prefix(&prefix)
                            .context("Codex final message disagrees with streamed text")?;
                        Ok(if remainder.is_empty() {
                            vec![]
                        } else {
                            vec![text(remainder)]
                        })
                    }
                    _ => self.codex_item(item, method == "item/completed"),
                }
            }
            "turn/completed" => {
                let t = &p["turn"];
                let error = (t["status"] == "failed").then(|| {
                    t["error"]["message"]
                        .as_str()
                        .unwrap_or("Codex turn failed")
                        .to_owned()
                });
                if self.rich.compact_id.is_some() {
                    Ok(self.compact_event(Some(error)))
                } else {
                    Ok(self.finish(error))
                }
            }
            _ => Ok(vec![]),
        }
    }
    fn codex_item(&mut self, record: &Value, done: bool) -> Result<Vec<Effect>> {
        if record["type"] == "subAgentActivity" {
            let child = string(record, "agentThreadId")?;
            let mut row = self.item(format!("agent:{child}"), ActivityKind::Agent, child);
            row.work = Some(agent_chat_core::WorkKind::Child);
            if let Some(path) = record["agentPath"].as_str() {
                row.title = path.into();
            }
            match record["kind"].as_str() {
                Some("started") => row.status = "running".into(),
                Some("interrupted") => row.status = "interrupted".into(),
                Some("completed") => row.status = "completed".into(),
                _ => {}
            }
            return Ok(vec![self.activity(row)]);
        }
        let (kind, title, fields): (_, _, &[&str]) = match string(record, "type")? {
            "commandExecution" => (
                ActivityKind::Command,
                record["command"].as_str().unwrap_or("Command"),
                &["aggregatedOutput", "cwd", "exitCode"],
            ),
            "mcpToolCall" => (
                ActivityKind::Mcp,
                record["tool"].as_str().unwrap_or("MCP tool"),
                &["server", "arguments", "result", "error"],
            ),
            "collabAgentToolCall" => (
                ActivityKind::Agent,
                record["tool"].as_str().unwrap_or("Agent"),
                &["prompt", "receiverThreadIds", "agentsStates"],
            ),
            "fileChange" => (ActivityKind::Tool, "File changes", &["changes"]),
            "dynamicToolCall" => (
                ActivityKind::Tool,
                record["tool"].as_str().unwrap_or("Tool"),
                &["arguments", "contentItems"],
            ),
            "webSearch" => (ActivityKind::Tool, "Web search", &["query", "results"]),
            "reasoning" => (ActivityKind::Thought, "Reasoning summary", &["summary"]),
            "plan" => (ActivityKind::Plan, "Plan", &["text"]),
            "contextCompaction" => (ActivityKind::Compaction, "Context compaction", &[]),
            _ => return Ok(vec![]),
        };
        let mut item = self.item(string(record, "id")?.into(), kind, title);
        item.title = title.into();
        if record["type"] == "fileChange" {
            item.patches = record["changes"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| {
                    Some(agent_chat_core::FilePatch {
                        path: v["path"].as_str()?.into(),
                        patch: bounded(v["diff"].as_str()?),
                    })
                })
                .collect();
        }
        item.waiting_on_work = record["type"] == "collabAgentToolCall" && record["tool"] == "wait";
        let body = fields
            .iter()
            .filter_map(|k| record.get(k).filter(|v| !v.is_null()).map(display))
            .collect::<Vec<_>>()
            .join("\n");
        if !body.is_empty() {
            item.body = bounded(&body);
        }
        item.status = record["status"]
            .as_str()
            .unwrap_or(if done { "completed" } else { "running" })
            .into();
        let mut events = vec![self.activity(item.clone())];
        if record["type"] == "commandExecution" && done && record["processId"].is_string() {
            events.extend(self.refresh_terminals());
        }
        if kind == ActivityKind::Agent {
            for agent in record["receiverThreadIds"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
            {
                let state = &record["agentsStates"][agent];
                let mut child = self.item(format!("agent:{agent}"), ActivityKind::Agent, agent);
                child.work = Some(agent_chat_core::WorkKind::Child);
                child.parent_id = Some(item.id.clone());
                if let Some(status) = state["status"].as_str() {
                    child.status = status.into();
                }
                if let Some(message) = state["message"].as_str() {
                    child.body = bounded(message);
                }
                events.push(self.activity(child));
            }
        }
        Ok(events)
    }
}
