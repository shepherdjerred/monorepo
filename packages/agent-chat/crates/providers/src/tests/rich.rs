use super::*;
use crate::Input;
use agent_chat_core::{ActivityKind, ChatEvent, ControlAction};

fn activities(items: Vec<Effect>) -> Vec<agent_chat_core::ActivityItem> {
    items
        .into_iter()
        .filter_map(|e| match e {
            Effect::Emit(Event::Rich {
                event: ChatEvent::Activity { item },
            }) => Some(item),
            _ => None,
        })
        .collect()
}

fn acp(w: &mut Wire, sid: &str, update: Value) -> Result<Vec<Effect>> {
    w.frame(json!({"method":"session/update","params":{"sessionId":sid,"update":update}}))
}

#[test]
fn patch_sources_preserve_scope_and_partial_acp_updates() -> Result<()> {
    let mut c = fixture(Protocol::Codex);
    let item = activities(c.codex_event("item/completed",&json!({"threadId":"session",
        "item":{"type":"fileChange","id":"edit","changes":[{"path":"a.rs","diff":"@@ first"},{"path":"b.rs","diff":"@@ second"}]}}),None)?);
    assert_eq!(item[0].patches[1].path, "b.rs");
    assert_eq!(item[0].patches[1].patch, "@@ second");
    let turn = activities(c.codex_event(
        "turn/diff/updated",
        &json!({"threadId":"session","turnId":"t","diff":"@@ cumulative"}),
        None,
    )?);
    assert_eq!(turn[0].turn_patch.as_deref(), Some("@@ cumulative"));
    assert!(turn[0].patches.is_empty());
    assert_eq!(turn[0].turn_id.as_deref(), Some("t"));
    let mut a = fixture(Protocol::Acp);
    let acp_diff = json!({"sessionUpdate":"tool_call","toolCallId":"tool","content":[{"type":"diff","path":"a","oldText":"before","newText":"after"}]});
    acp(&mut a, "session", acp_diff)?;
    let item = activities(acp(
        &mut a,
        "session",
        json!({"sessionUpdate":"tool_call_update","toolCallId":"tool","status":"completed"}),
    )?);
    assert_eq!(item[0].patches[0].patch, "-before\n+after\n");
    Ok(())
}

#[test]
fn claude_permission_snapshot_follows_the_provider() -> Result<()> {
    let mut w = fixture(Protocol::Claude);
    w.rich.claude_cli_modes = ["manual", "auto", "plan"].map(str::to_owned).into();
    let effective = |wire: &Wire| -> Result<String> {
        Ok(wire
            .rich
            .caps
            .options
            .iter()
            .find(|o| o.id == "mode")
            .context("missing permission mode")?
            .value
            .clone())
    };
    w.claude_frame(&json!({"type":"control_response","response":{"request_id":"init","subtype":"success","response":{}}}))?;
    assert_eq!(effective(&w)?, "");
    w.claude_frame(&json!({"type":"control_response","response":{"request_id":"init","subtype":"success","response":{"current_permission_mode":"auto"}}}))?;
    assert_eq!(effective(&w)?, "auto");
    w.claude_frame(&json!({"type":"system","subtype":"init","permissionMode":"default"}))?;
    assert_eq!(effective(&w)?, "manual");
    Ok(())
}

#[test]
fn policy_selectors_honor_managed_codex_and_claude_restrictions() -> Result<()> {
    let mut c = fixture(Protocol::Codex);
    let effects = c.codex_result("initialize", &json!({}))?;
    let Some(Effect::Send(start)) = effects.last() else {
        anyhow::bail!("Codex did not send thread/start");
    };
    assert_eq!(start["method"], "thread/start");
    let params = start["params"]
        .as_object()
        .context("thread start options")?;
    for key in [
        "approvalPolicy",
        "approvalsReviewer",
        "sandbox",
        "permissions",
    ] {
        assert!(!params.contains_key(key), "thread start overrides {key}");
    }
    c.codex_result(
        "thread/start",
        &json!({"thread":{"id":"session"},"approvalPolicy":"on-request",
        "approvalsReviewer":"user","sandbox":{"type":"readOnly"}}),
    )?;
    c.codex_result("thread/settings/update", &json!({}))?;
    c.codex_result(
        "configRequirements/read",
        &json!({"requirements":{"allowedSandboxModes":["read-only"],
        "allowedApprovalPolicies":["on-request"],"allowedApprovalsReviewers":["user"]}}),
    )?;
    c.codex_result(
        "permissionProfile/list",
        &json!({"data":[{"id":"local","allowed":true},{"id":"restricted","allowed":false}]}),
    )?;
    let profiles = c
        .rich
        .caps
        .options
        .iter()
        .find(|o| o.id == "permissions")
        .context("missing profiles")?;
    assert_eq!(profiles.choices.len(), 1);
    assert_eq!(profiles.choices[0].id, "local");
    for (id, expected) in [
        ("approvalPolicy", "on-request"),
        ("approvalsReviewer", "user"),
        ("sandboxPolicy", "read-only"),
    ] {
        let opt = c
            .rich
            .caps
            .options
            .iter()
            .find(|o| o.id == id)
            .context("missing managed choice")?;
        assert_eq!(opt.choices.len(), 1);
        assert_eq!(opt.choices[0].id, expected);
        assert_eq!(opt.value, expected);
    }
    assert!(
        c.command(Command::Control {
            id: "c".into(),
            action: ControlAction::SetOption {
                id: "sandboxPolicy".into(),
                value: "danger-full-access".into()
            }
        })
        .is_err()
    );
    let mut a = fixture(Protocol::Claude);
    a.rich.claude_cli_modes = ["manual", "plan", "auto", "acceptEdits", "bypassPermissions"]
        .map(str::to_owned)
        .into();
    a.claude_frame(&json!({"type":"control_response","response":{"request_id":"permission-policy","subtype":"success",
        "response":{"effective":{"disableAutoMode":"disable","permissions":{"disableBypassPermissionsMode":"disable"}}}}}))?;
    assert_eq!(a.modes, ["manual", "plan", "acceptEdits"]);
    Ok(())
}

#[test]
fn action_labels_come_from_protocol_types_and_not_the_prose() -> Result<()> {
    use agent_chat_core::RequestKind;
    for (method, kind) in [
        (
            "item/commandExecution/requestApproval",
            RequestKind::ApproveCommand,
        ),
        (
            "item/fileChange/requestApproval",
            RequestKind::ApproveAction,
        ),
    ] {
        let mut w = fixture(Protocol::Codex);
        let effects = w.codex_event(
            method,
            &json!({"threadId":"session","reason":"Answer question"}),
            Some(&json!(4)),
        )?;
        assert!(
            effects
                .iter()
                .any(|e| matches!(e,Effect::Emit(Event::Request{kind:actual,..}) if *actual==kind))
        );
    }
    let mut a = fixture(Protocol::Acp);
    let effects = a.acp_event(
        "_cursor/create_plan",
        &json!({"plan":"Approve command"}),
        Some(&json!(3)),
    )?;
    assert!(effects.iter().any(|e| matches!(
        e,
        Effect::Emit(Event::Request {
            kind: RequestKind::ReviewPlan,
            ..
        })
    )));
    Ok(())
}

#[test]
fn codex_network_approval_identifies_the_destination_and_exact_choices() -> Result<()> {
    use agent_chat_core::RequestKind;
    let mut wire = fixture(Protocol::Codex);
    let effects = wire.codex_event(
        "item/commandExecution/requestApproval",
        &json!({
            "threadId": "session",
            "networkApprovalContext": {"host":"artifacts.example.com","protocol":"https","port":8443},
            "availableDecisions": ["accept", "decline"]
        }),
        Some(&json!(5)),
    )?;
    let (prompt, choices) = effects
        .iter()
        .find_map(|effect| match effect {
            Effect::Emit(Event::Request {
                kind: RequestKind::ApproveAction,
                title,
                options,
                ..
            }) => Some((title, options)),
            _ => None,
        })
        .context("expected a network permission request")?;
    assert_eq!(
        prompt,
        "Allow network access\nDestination: artifacts.example.com\nProtocol: https\nPort: 8443"
    );
    assert_eq!(
        choices
            .iter()
            .map(|choice| choice.id.as_str())
            .collect::<Vec<_>>(),
        ["accept", "decline"]
    );
    Ok(())
}

#[test]
fn resumed_codex_is_ready_only_after_restore_choices_have_arrived() -> Result<()> {
    let mut wire = Wire::new(
        Protocol::Codex,
        "codex",
        Path::new("/project"),
        Some("session"),
        String::new(),
    );
    let discovery = wire.codex_result("thread/resume", &json!({"thread":{"id":"session"},
        "approvalPolicy":"on-request","approvalsReviewer":"user","sandbox":{"type":"workspaceWrite"},"activePermissionProfile":null}))?;
    let mut profiles = None;
    for e in discovery {
        if let Effect::Send(frame) = e {
            let result = match frame["method"].as_str() {
                Some("permissionProfile/list") => {
                    profiles = Some(frame["id"].clone());
                    continue;
                }
                Some("model/list" | "collaborationMode/list") => json!({"data":[]}),
                Some("configRequirements/read") => json!({"requirements":null}),
                Some("thread/settings/update") => json!({}),
                other => anyhow::bail!("unexpected probe {other:?}"),
            };
            wire.frame(json!({"id":frame["id"],"result":result}))?;
            assert!(!wire.ready);
        }
    }
    wire.frame(json!({"id":profiles.context("missing profile probe")?,"result":{"data":[{"id":"local","allowed":true}]}}))?;
    assert!(wire.ready);
    let set = sent(wire.command(Command::Control {
        id: "restore".into(),
        action: ControlAction::SetOption {
            id: "permissions".into(),
            value: "local".into(),
        },
    })?)?;
    assert_eq!(
        set["params"],
        json!({"threadId":"session","permissions":"local"})
    );
    Ok(())
}

#[test]
fn background_terminal_snapshot_reconciles_only_at_end_of_pagination() -> Result<()> {
    use agent_chat_core::WorkKind;
    let mut c = fixture(Protocol::Codex);
    let row = json!({"command":"cargo test","processId":"7","itemId":"command"});
    let items = activities(c.terminal_page(&json!({"data":[row],"nextCursor":null}))?);
    assert_eq!(items[0].work, Some(WorkKind::BackgroundCommand));
    assert!(items[0].is_active_work());
    c.refresh_terminals();
    let midway = activities(c.terminal_page(&json!({"data":[],"nextCursor":"page2"}))?);
    assert!(midway.is_empty());
    let end = activities(c.terminal_page(&json!({"data":[]}))?);
    assert!(!end[0].is_active_work());
    assert!(end[0].actions.is_empty());
    Ok(())
}

#[test]
fn acp_options_replace_early_metadata_and_validate_again_after_mutation() -> Result<()> {
    let mut w = Wire::new(
        Protocol::Acp,
        "fixture",
        Path::new("/project"),
        None,
        String::new(),
    );
    w.model = Some("b".into());
    w.mode = Some("write".into());
    acp(
        &mut w,
        "s",
        json!({"sessionUpdate":"available_commands_update","availableCommands":[{"name":"compact"}]}),
    )?;
    let config = json!([
        {"id":"m","category":"model","type":"select","name":"Model","currentValue":"a","options":[{"value":"a"},{"value":"b"}]},
        {"id":"mode","type":"select","currentValue":"read","options":[{"value":"read"},{"value":"write"}]},
        {"id":"thinking-budget","category":"thought_level","type":"select","currentValue":"low","options":[{"value":"low"}]}
    ]);
    let first = w.acp_result(
        "session/new",
        &json!({"sessionId":"s","configOptions":config}),
    )?;
    assert!(w.rich.caps.compact);
    assert_eq!(w.rich.caps.options[0].category.as_deref(), Some("model"));
    assert_eq!(w.rich.caps.options[1].category, None);
    assert_eq!(
        w.rich.caps.options[2].category.as_deref(),
        Some("thought_level")
    );
    let legacy = serde_json::from_value::<agent_chat_core::SessionOption>(
        json!({"id":"mode","label":"Mode","value":"read","choices":[]}),
    )?;
    assert_eq!(serde_json::to_value(&legacy)?.get("category"), None);
    assert_eq!(
        first
            .iter()
            .filter(|e| matches!(e, Effect::Send(_)))
            .count(),
        1
    );
    assert_eq!(sent(first)?["params"]["configId"], "m");
    let ack = json!({"configOptions":[{"id":"mode","type":"select","currentValue":"read","options":[{"value":"read"}]}]});
    assert!(w.acp_result("session/set_config_option", &ack).is_err());
    assert!(!w.ready);
    Ok(())
}

#[test]
fn acp_activity_merges_sparse_patches_and_cancels_pending_permissions() -> Result<()> {
    let mut w = fixture(Protocol::Acp);
    w.active = true;
    acp(
        &mut w,
        "session",
        json!({"sessionUpdate":"tool_call","toolCallId":"x","kind":"execute","title":"Build","rawInput":{"cmd":"cargo build"}}),
    )?;
    let row=activities(acp(&mut w,"session",json!({"sessionUpdate":"tool_call_update","toolCallId":"x","status":"completed","rawOutput":"built"}))?).pop().context("missing activity")?;
    assert_eq!(row.kind, ActivityKind::Command);
    assert_eq!(row.title, "Build");
    assert!(row.body.contains("cargo build") && row.body.contains("built"));
    for id in [7, 8] {
        w.frame(json!({"id":id,"method":"session/request_permission","params":{"sessionId":"session","options":[{"optionId":"no","name":"No"}]}}))?;
    }
    let frames = w.command(Command::Cancel)?;
    let mut cancelled = frames
        .into_iter()
        .filter_map(|e| match e {
            Effect::Send(v) if v["result"]["outcome"]["outcome"] == "cancelled" => v["id"].as_u64(),
            _ => None,
        })
        .collect::<Vec<_>>();
    cancelled.sort_unstable();
    assert_eq!(cancelled, [7, 8]);
    assert!(w.active);
    Ok(())
}

#[test]
fn acp_children_and_compaction_are_attributed_to_owner() -> Result<()> {
    let mut w = fixture(Protocol::Acp);
    let child=activities(acp(&mut w,"session",json!({"sessionUpdate":"subagent_update","sessionId":"child","title":"Tester","capabilities":{"cancel":{}}}))?).pop().context("missing child")?;
    let rows = activities(acp(
        &mut w,
        "child",
        json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Tests passed"}}),
    )?);
    assert_eq!(rows[0].parent_id.as_deref(), Some(child.id.as_str()));
    assert_eq!(rows[0].body, "Tests passed");
    acp(
        &mut w,
        "session",
        json!({"sessionUpdate":"compaction_summary_chunk","compactionId":"c","content":{"type":"text","text":"old"}}),
    )?;
    let c=activities(acp(&mut w,"session",json!({"sessionUpdate":"compaction_update","compactionId":"c","status":"completed","summary":[{"type":"text","text":"new"}]}))?).pop().context("missing compaction")?;
    assert_eq!((c.kind, c.body.as_str()), (ActivityKind::Compaction, "new"));
    let action = sent(w.command(Command::Control {
        id: "control".into(),
        action: ControlAction::Task {
            id: child.id,
            operation: "stop".into(),
        },
    })?)?;
    assert_eq!(action["params"]["sessionId"], "child");
    Ok(())
}

#[test]
fn codex_fork_requires_the_correct_completed_tail_and_provenance() -> Result<()> {
    let make = || {
        let mut w = fixture(Protocol::Codex);
        w.ready = false;
        w.rich.fork_turn = Some("kept".into());
        w.resume = Some("parent".into());
        w
    };
    let response = |tail: &str| json!({"thread":{"id":"child","forkedFromId":"parent","turns":[{"id":"kept","status":"completed"},{"id":tail,"status":"completed"}]}});
    assert!(
        make()
            .codex_result("thread/fork", &response("ignored-cut"))
            .is_err()
    );
    let mut w = make();
    let f = sent(w.codex_result("thread/fork", &json!({"thread":{"id":"child"}}))?)?;
    assert_eq!(f["method"], "thread/read");
    assert!(!w.ready);
    let mut r = response("kept");
    r["thread"]["forkedFromId"] = json!("wrong");
    assert!(w.codex_result("thread/read", &r).is_err());
    let discovery = w.codex_result("thread/read", &response("kept"))?;
    assert!(w.rich.codex_discovering);
    assert!(
        discovery
            .iter()
            .any(|e| matches!(e,Effect::Send(v) if v["method"]=="model/list"))
    );
    Ok(())
}

#[test]
fn codex_steer_requires_current_id_and_compaction_finishes_only_after_both_signals() -> Result<()> {
    for ack_first in [true, false] {
        let mut w = fixture(Protocol::Codex);
        w.active = true;
        w.turn = Some("turn".into());
        w.rich.caps.steer = true;
        let steer = |id: &str| Command::Steer {
            id: "key".into(),
            expected_turn: id.into(),
            parts: vec![Input::Text {
                text: "steer".into(),
            }],
        };
        assert!(w.command(steer("stale")).is_err());
        let rpc = sent(w.command(steer("turn"))?)?;
        assert_eq!(rpc["params"]["expectedTurnId"], "turn");
        assert!(
            matches!(w.frame(json!({"id":rpc["id"],"result":{"turnId":"turn"}}))?.as_slice(),[Effect::Emit(Event::ControlResult{id,error:None})] if id=="key")
        );
        w.finish(None);
        w.rich.caps.compact = true;
        let r = sent(w.command(Command::Control {
            id: "compact".into(),
            action: ControlAction::Compact,
        })?)?;
        let ack = json!({"id":r["id"],"result":{}});
        let done = json!({"method":"turn/completed","params":{"threadId":"session","turn":{"id":"compact-turn","status":"completed"}}});
        let (first, second) = if ack_first { (ack, done) } else { (done, ack) };
        assert!(w.frame(first)?.is_empty());
        assert!(w.active);
        assert!(
            matches!(w.frame(second)?.as_slice(),[Effect::Emit(Event::ControlResult{id,error:None})] if id=="compact")
        );
        assert!(!w.active);
    }
    Ok(())
}

#[test]
fn input_contract_keeps_files_typed_and_mcp_details_omit_config() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("diagram.png");
    std::fs::write(&path, [1, 2, 3])?;
    let input = || Command::Input {
        parts: vec![
            Input::Text {
                text: "look".into(),
            },
            Input::File {
                path: path.clone(),
                mime: "image/png".into(),
            },
        ],
    };
    let mut w = fixture(Protocol::Acp);
    assert!(w.command(input()).is_err());
    assert!(!w.active);
    w.rich.caps.attachments = vec!["image/*".into()];
    w.rich.acp_prompt = json!({"image":true});
    let rpc = sent(w.command(input())?)?;
    assert_eq!(
        rpc["params"]["prompt"][1],
        json!({"type":"image","mimeType":"image/png","data":"AQID"})
    );
    let mut w = fixture(Protocol::Claude);
    w.rich.caps.attachments = vec!["image/png".into()];
    assert_eq!(
        sent(w.command(input())?)?["message"]["content"][1]["source"]["media_type"],
        "image/png"
    );
    let record = json!({"name":"agent","config":{"env":{"TEST":"private-value"}},"session":{"status":"ready","tools":[{"name":"lookup"}]}});
    let mcp = activities(vec![w.mcp_inventory(&[record], false)])
        .pop()
        .context("missing inventory")?;
    assert!(mcp.body.contains("lookup") && mcp.body.contains("ready"));
    assert!(!mcp.body.contains("private-value"));
    Ok(())
}

#[test]
fn claude_context_identifies_model_effort_and_retires_stale_task_actions() -> Result<()> {
    let mut w = fixture(Protocol::Claude);
    w.frame(json!({"type":"control_response","response":{"subtype":"success","request_id":"init","response":{"models":[{"value":"default","resolvedModel":"resolved","displayName":"Default","supportedEffortLevels":["low","high"]}],"commands":[{"name":"compact"}]}}}))?;
    w.frame(json!({"type":"control_response","response":{"subtype":"success","request_id":"context:1","response":{"model":"resolved","totalTokens":23,"maxTokens":100}}}))?;
    let effort = w
        .rich
        .caps
        .options
        .iter()
        .find(|o| o.id == "effort")
        .context("missing effort")?;
    assert_eq!(effort.choices.len(), 2);
    let control = sent(w.command(Command::Control {
        id: "set".into(),
        action: ControlAction::SetOption {
            id: "effort".into(),
            value: "high".into(),
        },
    })?)?;
    assert_eq!(
        control["request"],
        json!({"subtype":"apply_flag_settings","settings":{"effortLevel":"high"}})
    );
    let task = |run: &str| json!({"type":"system","subtype":"task_started","task_id":"task","run_id":run,"task_type":"local_bash","description":"Build"});
    let a = activities(w.frame(task("001"))?)
        .pop()
        .context("first run missing")?;
    assert!(a.actions.contains(&"stop".into()));
    let b = activities(w.frame(task("002"))?)
        .pop()
        .context("second run missing")?;
    ensure!(a.id != b.id);
    assert!(
        w.command(Command::Control {
            id: "late".into(),
            action: ControlAction::Task {
                id: a.id,
                operation: "stop".into()
            }
        })
        .is_err()
    );
    assert!(w.frame(task("001"))?.is_empty());
    let stop = sent(w.command(Command::Control {
        id: "stop".into(),
        action: ControlAction::Task {
            id: b.id,
            operation: "stop".into(),
        },
    })?)?;
    assert_eq!(
        stop["request"],
        json!({"subtype":"stop_task","task_id":"task"})
    );
    Ok(())
}

#[test]
fn muse_fork_provenance_and_native_steer_are_required() -> Result<()> {
    let mut w = fixture(Protocol::Muse);
    w.rich.caps.steer = true;
    w.active = true;
    w.frame(json!({"method":"turn/started","params":{"sessionId":"session","turnId":"t"}}))?;
    let req = sent(w.command(Command::Steer {
        id: "s".into(),
        expected_turn: "t".into(),
        parts: vec![Input::Text {
            text: "hello".into(),
        }],
    })?)?;
    assert_eq!(req["params"]["expectedTurnId"], "t");
    assert_eq!(req["params"]["sessionId"], "session");
    ensure!(
        w.frame(json!({"id":req["id"],"result":{"turnId":"different"}}))
            .is_err()
    );
    w.resume = Some("original".into());
    assert!(w.muse_result("session/fork",&json!({"session":{"sessionId":"new","forkedFrom":{"sessionId":"original","cutExplicit":false}}})).is_err());
    Ok(())
}
