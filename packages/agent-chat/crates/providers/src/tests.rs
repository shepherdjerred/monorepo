use std::path::Path;

use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};

use crate::{
    Command, Event, Protocol, Registry,
    wire::{Effect, Wire},
};

mod rich;

#[test]
fn acp_worker_replacement_requires_advertised_session_recovery() -> Result<()> {
    for (caps, expected) in [
        (json!({}), false),
        (json!({"loadSession": true}), true),
        (json!({"sessionCapabilities":{"resume":{}}}), true),
    ] {
        let mut wire = fixture(Protocol::Acp);
        wire.acp_result(
            "initialize",
            &json!({"protocolVersion":1, "agentCapabilities": caps}),
        )?;
        assert_eq!(wire.rich.caps.resumable, expected);
    }
    let mut wire = fixture(Protocol::Acp);
    wire.resume = Some("original".into());
    assert!(
        wire.acp_result("session/load", &json!({"sessionId":"other"}))
            .is_err()
    );
    wire.acp_result("session/resume", &json!({}))?;
    assert_eq!(wire.session, "original");
    Ok(())
}

fn fixture(protocol: Protocol) -> Wire {
    let mut wire = Wire::new(
        protocol,
        "fixture",
        Path::new("/project"),
        None,
        "session".into(),
    );
    wire.mark_ready("session");
    wire
}

fn emitted_text(effects: Vec<Effect>) -> String {
    effects
        .into_iter()
        .filter_map(|e| {
            if let Effect::Emit(Event::Text { text }) = e {
                Some(text)
            } else {
                None
            }
        })
        .collect()
}

fn request(effects: &[Effect]) -> Result<String> {
    effects
        .iter()
        .find_map(|e| {
            if let Effect::Emit(Event::Request { request_id, .. }) = e {
                Some(request_id.clone())
            } else {
                None
            }
        })
        .context("request missing")
}

fn sent(effects: Vec<Effect>) -> Result<Value> {
    effects
        .into_iter()
        .find_map(|e| {
            if let Effect::Send(v) = e {
                Some(v)
            } else {
                None
            }
        })
        .context("wire frame missing")
}

#[test]
fn four_acp_adapters_share_versioned_initialization() {
    let registry = Registry::discover();
    for id in ["grok", "kimi", "antigravity", "cursor"] {
        assert!(
            registry
                .providers
                .iter()
                .zip(&registry.programs)
                .any(|(p, cmd)| p.id == id && cmd.protocol == Protocol::Acp)
        );
    }
    assert_eq!(registry.list().len(), 7);
}

#[cfg(unix)]
#[test]
fn minimal_gui_path_discovers_user_tools_without_searching_the_project() -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let home = tempfile::tempdir()?;
    let bin = home.path().join(".local/bin");
    std::fs::create_dir_all(&bin)?;
    let tool = bin.join("agent-chat-fixture");
    std::fs::write(&tool, b"#!/bin/sh\nexit 0\n")?;
    std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o700))?;
    let paths = crate::discovery_path("/usr/bin:.:/bin:".into(), Some(home.path()));
    assert!(std::env::split_paths(&paths).all(|p| p.is_absolute()));
    assert_eq!(
        which::which_in_global("agent-chat-fixture", Some(&paths))?.next(),
        Some(tool)
    );
    #[cfg(target_os = "macos")]
    assert!(std::env::split_paths(&paths).any(|p| p == Path::new("/opt/homebrew/bin")));
    let wrappers = home.path().join(".local/share/agent-bin");
    std::fs::create_dir_all(&wrappers)?;
    std::fs::copy(
        bin.join("agent-chat-fixture"),
        wrappers.join("agent-chat-fixture"),
    )?;
    assert_eq!(
        crate::resolve(Path::new("agent-chat-fixture"), &paths, Some(&wrappers)),
        Some(wrappers.join("agent-chat-fixture"))
    );
    std::fs::remove_file(bin.join("agent-chat-fixture"))?;
    assert!(crate::resolve(Path::new("agent-chat-fixture"), &paths, Some(&wrappers)).is_none());
    Ok(())
}

#[test]
fn cursor_plan_requires_actual_decision_and_returns_response_to_requester() -> Result<()> {
    let mut wire = fixture(Protocol::Acp);
    let frame = json!({"jsonrpc":"2.0","id":"p","method":"cursor/create_plan","params":{"plan":"A real plan","todos":[]}});
    let offered = wire.frame(frame)?;
    let req = request(&offered)?;
    assert!(!offered.iter().any(|e| matches!(e, Effect::Send(_))));
    let decision = sent(wire.command(Command::Decide {
        request_id: req.clone(),
        option_id: "rejected".into(),
    })?)?;
    assert_eq!(
        decision,
        json!({"jsonrpc":"2.0","id":"p","result":{"outcome":{"outcome":"rejected"}}})
    );
    assert!(
        wire.command(Command::Decide {
            request_id: req,
            option_id: "accepted".into()
        })
        .is_err()
    );
    Ok(())
}

#[test]
fn questions_collect_multiple_answers_before_sending_one_reply() -> Result<()> {
    let mut wire = fixture(Protocol::Acp);
    let qs = json!({"id":11,"method":"cursor/ask_question","params":{"questions":[{"id":"a","prompt":"first","options":[{"id":"x","label":"X"}]},{"id":"b","prompt":"second","options":[{"id":"y","label":"Y"}]}]}});
    let req = request(&wire.frame(qs)?)?;
    let mid = wire.command(Command::Decide {
        request_id: req,
        option_id: "choice-0".into(),
    })?;
    ensure!(
        !mid.iter().any(|e| matches!(e, Effect::Send(_))),
        "premature reply"
    );
    let result = sent(wire.command(Command::Decide {
        request_id: request(&mid)?,
        option_id: "choice-0".into(),
    })?)?;
    assert_eq!(
        result["result"]["outcome"]["answers"],
        json!([{"questionId":"a","selectedOptionIds":["x"]},{"questionId":"b","selectedOptionIds":["y"]}])
    );
    Ok(())
}

#[test]
fn muse_acknowledges_presentation_then_decides_on_the_guarded_requirement() -> Result<()> {
    let mut wire = fixture(Protocol::Muse);
    let requirement = json!({"approvalId":"approve","sourceIndex":3});
    let offered=wire.frame(json!({"id":12,"method":"approval/request","params":{"sessionId":"session","toolName":"shell","approvalId":"approve","currentRequirementId":requirement,"availableChoices":[{"choiceId":"reject","label":"Deny"}]}}))?;
    let req = request(&offered)?;
    assert_eq!(sent(offered)?["result"], json!({}));
    let response = sent(wire.command(Command::Decide {
        request_id: req,
        option_id: "reject".into(),
    })?)?;
    assert_eq!(response["method"], "approval/decide");
    assert_eq!(response["params"]["requirementId"], requirement);
    assert_eq!(response["params"]["choiceId"], "reject");
    Ok(())
}

#[test]
fn text_answers_follow_each_vendors_native_shape_and_limits() -> Result<()> {
    let input = json!({"questions":[{"id":"q","question":"Which format?","options":[{"label":"CSV"}],"isOther":true}]});
    let text = "YAML 🦀";
    let samples = [
        (
            Protocol::Codex,
            json!({"id":7,"method":"item/tool/requestUserInput","params":input}),
            "/result/answers/q/answers/0",
            None,
        ),
        (
            Protocol::Muse,
            json!({"id":7,"method":"userInput/request","params":{"userInputId":"u","questions":input["questions"]}}),
            "/params/answers/0/freeText",
            Some(500),
        ),
        (
            Protocol::Claude,
            json!({"type":"control_request","request_id":"7","request":{"subtype":"can_use_tool","tool_name":"AskUserQuestion","input":input}}),
            "/response/response/updatedInput/answers/Which format?",
            None,
        ),
    ];
    for (protocol, frame, pointer, limit) in samples {
        let mut wire = fixture(protocol);
        let effects = wire.frame(frame)?;
        let menu = request(&effects)?;
        assert!(effects.iter().any(|e| matches!(e,Effect::Emit(Event::Request{accepts_text:true,max_reply_chars,..}) if *max_reply_chars==limit)));
        assert!(
            wire.command(Command::Reply {
                request_id: menu.clone(),
                text: " ".into()
            })
            .is_err()
        );
        if let Some(limit) = limit {
            assert!(
                wire.command(Command::Reply {
                    request_id: menu.clone(),
                    text: "🦀".repeat(limit as usize + 1)
                })
                .is_err()
            );
        }
        let response = sent(wire.command(Command::Reply {
            request_id: menu.clone(),
            text: text.into(),
        })?)?;
        assert_eq!(response.pointer(pointer), Some(&json!(text)));
        assert!(
            wire.command(Command::Reply {
                request_id: menu,
                text: "duplicate".into()
            })
            .is_err()
        );
    }
    Ok(())
}

#[test]
fn closed_choices_stay_closed_and_withdrawal_displays_only_the_next_live_request() -> Result<()> {
    let mut wire = fixture(Protocol::Codex);
    let ask = |id, secret| json!({"id":id,"method":"item/tool/requestUserInput","params":{"questions":[{"id":"q","question":"Which format?","options":[{"label":"CSV"}],"isSecret":secret,"isOther":secret}]}});
    let resolve = |id| json!({"method":"serverRequest/resolved","params":{"threadId":"session","requestId":id}});
    let first = wire.frame(ask(json!(1), false))?;
    assert!(matches!(
        first.first(),
        Some(Effect::Emit(Event::Request {
            accepts_text: false,
            ..
        }))
    ));
    let first_id = request(&first)?;
    assert!(
        wire.command(Command::Reply {
            request_id: first_id.clone(),
            text: "No".into()
        })
        .is_err()
    );
    assert!(wire.frame(ask(json!("hidden"), false))?.is_empty());
    assert!(wire.frame(ask(json!(3), true))?.is_empty());
    assert!(wire.frame(resolve(json!("hidden")))?.is_empty());
    let effects = wire.frame(resolve(json!(1)))?;
    assert!(
        matches!(effects.first(),Some(Effect::Emit(Event::RequestWithdrawn{request_id})) if request_id==&first_id)
    );
    assert!(matches!(
        effects.last(),
        Some(Effect::Emit(Event::Request {
            accepts_text: false,
            ..
        }))
    ));
    assert!(
        wire.command(Command::Decide {
            request_id: first_id,
            option_id: "choice-0".into()
        })
        .is_err()
    );
    let reply = sent(wire.command(Command::Decide {
        request_id: request(&effects)?,
        option_id: "choice-0".into(),
    })?)?;
    assert_eq!(reply["id"], 3);
    assert!(wire.frame(resolve(json!(3)))?.is_empty());
    Ok(())
}

#[test]
fn muse_and_claude_withdraw_by_vendor_id_and_reject_delayed_answers() -> Result<()> {
    let question = json!([{"id":"q","question":"Which format?","options":[{"label":"CSV"}]}]);
    for (protocol, ask, withdraw) in [
        (
            Protocol::Claude,
            json!({"type":"control_request","request_id":"a","request":{"subtype":"can_use_tool","tool_name":"Read","input":{"path":"plan.md"}}}),
            json!({"type":"control_cancel_request","request_id":"a"}),
        ),
        (
            Protocol::Muse,
            json!({"id":42,"method":"userInput/request","params":{"userInputId":"b","questions":question}}),
            json!({"method":"userInput/settled","params":{"sessionId":"session","userInputId":"b"}}),
        ),
        (
            Protocol::Muse,
            json!({"id":42,"method":"approval/request","params":{"approvalId":"b","toolName":"Read","currentRequirementId":{"approvalId":"b","sourceIndex":0},"availableChoices":[{"choiceId":"allow","label":"Allow"}]}}),
            json!({"method":"approval/resolved","params":{"sessionId":"session","approvalId":"b"}}),
        ),
    ] {
        let mut wire = fixture(protocol);
        let menu = request(&wire.frame(ask)?)?;
        let effects = wire.frame(withdraw)?;
        assert!(
            matches!(effects.as_slice(),[Effect::Emit(Event::RequestWithdrawn {request_id})] if request_id==&menu)
        );
        assert!(
            wire.command(Command::Reply {
                request_id: menu,
                text: "old".into()
            })
            .is_err()
        );
    }
    Ok(())
}

#[test]
fn null_id_protocol_errors_remain_uncorrelated_and_include_the_provider_reason() -> Result<()> {
    let mut wire = fixture(Protocol::Acp);
    let msg = wire
        .frame(json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Invalid frame"}}))
        .err()
        .context("unexpectedly accepted a response with no request ID")?;
    ensure!(msg.to_string().contains("-32700") && msg.to_string().contains("Invalid frame"));
    Ok(())
}

#[test]
fn codex_policy_amendments_require_the_explicit_scoped_choice() -> Result<()> {
    let mut wire = fixture(Protocol::Codex);
    let offered = wire.frame(json!({"id":4,"method":"item/commandExecution/requestApproval","params":{"threadId":"session","command":"cargo test","proposedExecpolicyAmendment":["cargo","test"]}}))?;
    let Some(Effect::Emit(Event::Request {
        request_id,
        options,
        ..
    })) = offered.first()
    else {
        bail!("expected a decision");
    };
    let policy = options
        .iter()
        .find(|o| o.label.contains("Always allow") && o.label.contains("cargo"))
        .context("missing proposed policy")?;
    assert!(!offered.iter().any(|e| matches!(e, Effect::Send(_))));
    assert!(
        wire.command(Command::Decide {
            request_id: request_id.clone(),
            option_id: "other".into()
        })
        .is_err()
    );
    let output = sent(wire.command(Command::Decide {
        request_id: request_id.clone(),
        option_id: policy.id.clone(),
    })?)?;
    assert_eq!(
        output,
        json!({"id":4,"result":{"decision":{"acceptWithExecpolicyAmendment":{"execpolicy_amendment":["cargo","test"]}}}})
    );
    Ok(())
}

#[test]
fn codex_completion_emits_only_the_missing_text_suffix() -> Result<()> {
    let mut wire = fixture(Protocol::Codex);
    let first=wire.frame(json!({"method":"item/agentMessage/delta","params":{"threadId":"session","itemId":"i","delta":"hello "}}))?;
    let last=wire.frame(json!({"method":"item/completed","params":{"threadId":"session","item":{"type":"agentMessage","id":"i","text":"hello friends"}}}))?;
    assert_eq!(emitted_text(first), "hello ");
    assert_eq!(emitted_text(last), "friends");
    Ok(())
}

#[test]
fn claude_uses_the_original_control_request_id_for_denials() -> Result<()> {
    let mut wire = fixture(Protocol::Claude);
    let offered=wire.frame(json!({"type":"control_request","request_id":"permission-8","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"true"}}}))?;
    let r = sent(wire.command(Command::Decide {
        request_id: request(&offered)?,
        option_id: "deny".into(),
    })?)?;
    assert_eq!(r["response"]["request_id"], "permission-8");
    assert_eq!(r["response"]["response"]["behavior"], "deny");
    Ok(())
}

#[test]
fn unknown_acp_blocking_requests_always_receive_an_error() -> Result<()> {
    let mut wire = fixture(Protocol::Acp);
    let frame = sent(wire.frame(json!({"id":2,"method":"custom/write","params":{}}))?)?;
    if frame["error"]["code"] != -32601 {
        bail!("expected method-not-found");
    }
    Ok(())
}

#[test]
fn config_options_use_provider_ids_and_wait_for_acknowledgement() -> Result<()> {
    let mut wire = Wire::new(
        Protocol::Acp,
        "custom",
        Path::new("/project"),
        None,
        String::new(),
    );
    wire.model = Some("m2".into());
    let response = json!({"sessionId":"s","configOptions":[{"id":"runtime-model","type":"select","category":"model","currentValue":"m1","options":[{"group":"m","options":[{"value":"m1","name":"A"},{"value":"m2","name":"B"}]}]}]});
    let frame = sent(wire.acp_result("session/new", &response)?)?;
    assert_eq!(
        frame["params"],
        json!({"configId":"runtime-model","value":"m2","sessionId":"s"})
    );
    assert!(!wire.ready);
    let _events = wire.acp_result("session/set_config_option", &json!({}))?;
    assert!(wire.ready);
    Ok(())
}

#[tokio::test]
#[ignore = "requires the installed Muse Code CLI with its offline echo engine"]
async fn installed_muse_offline_session() -> Result<()> {
    let mut registry = Registry::discover();
    let index = registry
        .providers
        .iter()
        .position(|p| p.id == "muse")
        .context("missing Muse adapter")?;
    registry.programs[index]
        .args
        .extend(["--provider", "echo", "--no-session-log"].map(str::to_owned));
    let cwd = tempfile::tempdir()?;
    let mut session = registry.start("muse", cwd.path(), None).await?;
    session
        .commands
        .send(Command::Prompt {
            text: "MSP offline check".into(),
        })
        .await?;
    let reply = tokio::time::timeout(std::time::Duration::from_secs(20), async {
        let mut reply = String::new();
        while let Some(event) = session.events.recv().await {
            match event {
                Event::Text { text } => reply.push_str(&text),
                Event::Done => return Ok(reply),
                Event::Error { message }
                | Event::ConnectionLost { message }
                | Event::CommandRejected { message, .. } => bail!("{message}"),
                Event::Closed => break,
                _ => {}
            }
        }
        bail!("Muse closed before completion")
    })
    .await??;
    ensure!(
        reply.contains("MSP offline check"),
        "unexpected echo response"
    );
    session.commands.send(Command::Close).await?;
    while session.events.recv().await.is_some() {}
    Ok(())
}
#[test]
fn explicit_host_path_resolves_the_same_local_provider_in_a_worker() -> anyhow::Result<()> {
    let root = tempfile::tempdir()?;
    let path = root
        .path()
        .join(format!("codex{}", std::env::consts::EXE_SUFFIX));
    std::fs::write(&path, b"fixture for executable discovery")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700))?;
    }
    let registry = super::Registry::discover_with_path(root.path().as_os_str().to_owned());
    let index = registry
        .providers
        .iter()
        .position(|p| p.id == "codex")
        .expect("built-in Codex provider");
    assert_eq!(
        registry.programs[index].path.canonicalize()?,
        path.canonicalize()?
    );
    Ok(())
}
