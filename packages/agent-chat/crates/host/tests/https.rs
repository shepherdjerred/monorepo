//! Real HTTPS and SQLite through the same executable the desktop application launches.
use agent_chat_protocol::{
    Action, ChatCommand, ChatEvent, ChatState, ChatSummary, CommandId, CommandReceipt, CreateChat,
    HostInfo, PairRequest, PairResponse, ProjectInfo, RecordedEvent, TurnStatus, WorkspaceMode,
};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::json;
use std::{
    fs,
    path::Path,
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};
use tempfile::TempDir;

#[cfg(any(target_os = "macos", windows))]
#[path = "restart/acceptance.rs"]
mod restart;

struct Process(Child);
impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[cfg(any(target_os = "macos", windows))]
struct WorkerCleanup(std::path::PathBuf);

#[cfg(any(target_os = "macos", windows))]
impl WorkerCleanup {
    fn stop(&self) -> Result<()> {
        let status = Command::new(env!("CARGO_BIN_EXE_agent-chat-host"))
            .arg("--state-dir")
            .arg(&self.0)
            .arg("--stop-workers")
            .status()?;
        ensure!(status.success(), "could not unload isolated test workers");
        Ok(())
    }
}

#[cfg(any(target_os = "macos", windows))]
impl Drop for WorkerCleanup {
    fn drop(&mut self) {
        if let Err(error) = self.stop() {
            eprintln!("test worker cleanup: {error}");
        }
    }
}

#[derive(Deserialize)]
struct Discovery {
    url: String,
    certificate_sha256: String,
    token: String,
}
#[derive(Deserialize)]
struct Pairing {
    code: String,
    port: u16,
}
#[derive(Deserialize)]
struct Identity {
    certificate: Vec<u8>,
}

async fn start(dir: &Path, project: &Path, providers: &Path) -> Result<(Process, Discovery)> {
    start_with_bin(dir, project, providers, None).await
}

async fn start_with_bin(
    dir: &Path,
    project: &Path,
    providers: &Path,
    bin: Option<&Path>,
) -> Result<(Process, Discovery)> {
    let file = dir.join("connection.json");
    let _ = fs::remove_file(&file);
    #[cfg(any(target_os = "macos", windows))]
    let executable = {
        // Running jobs pin a release for their lifetime. Give the fixture its
        // own release just as the installer does, even if Cargo rebuilds.
        let release = dir
            .parent()
            .context("missing fixture root")?
            .join("host-release");
        fs::create_dir_all(&release)?;
        let executable = release.join(format!("agent-chat-host{}", std::env::consts::EXE_SUFFIX));
        if !executable.exists() {
            fs::copy(env!("CARGO_BIN_EXE_agent-chat-host"), &executable)?;
            fs::write(release.join("build-id"), "test-host")?;
        }
        executable
    };
    #[cfg(not(any(target_os = "macos", windows)))]
    let executable = Path::new(env!("CARGO_BIN_EXE_agent-chat-host"));
    let mut launch = Command::new(executable);
    if let Some(bin) = bin {
        let inherited = std::env::var_os("PATH").unwrap_or_default();
        let paths = std::iter::once(bin.to_path_buf()).chain(std::env::split_paths(&inherited));
        launch.env("PATH", std::env::join_paths(paths)?);
    }
    let child = launch
        .args(["--state-dir"])
        .arg(dir)
        .arg("--project")
        .arg(project)
        .arg("--providers")
        .arg(providers)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    let mut child = Process(child);
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        if let Ok(bytes) = fs::read(&file) {
            return Ok((child, serde_json::from_slice(&bytes)?));
        }
        ensure!(
            child.0.try_wait()?.is_none(),
            "host exited before discovery"
        );
        ensure!(Instant::now() < deadline, "host startup exceeded deadline");
        tokio::time::sleep(Duration::from_millis(15)).await;
    }
}

#[tokio::test]
async fn replay_a_real_provider_process_across_desktop_phone_and_host_restart() -> Result<()> {
    use reqwest::{Client, StatusCode, tls::Certificate};
    use sha2::{Digest, Sha256};
    let temp = TempDir::new()?;
    let dir = temp.path().join("host");
    #[cfg(any(target_os = "macos", windows))]
    let workers = WorkerCleanup(dir.clone());
    let peer = temp
        .path()
        .join(format!("acp-peer{}", std::env::consts::EXE_SUFFIX));
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/acp.rs");
    let compiled = Command::new("rustc")
        .arg("--edition=2024")
        .arg(fixture)
        .arg("-o")
        .arg(&peer)
        .output()?;
    ensure!(
        compiled.status.success(),
        "compiling ACP fixture: {}",
        String::from_utf8_lossy(&compiled.stderr)
    );
    let config = temp.path().join("providers.json");
    fs::write(
        &config,
        serde_json::to_vec(&json!([{"id":"fixture","name":"Scripted ACP","command":peer}]))?,
    )?;
    let bin = temp.path().join("bin");
    fs::create_dir(&bin)?;
    let muse = Command::new("rustc")
        .arg("--edition=2024")
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/muse_usage.rs"))
        .arg("-o")
        .arg(bin.join(format!("muse{}", std::env::consts::EXE_SUFFIX)))
        .output()?;
    ensure!(
        muse.status.success(),
        "compiling subscription fixture: {}",
        String::from_utf8_lossy(&muse.stderr)
    );
    let now = u64::try_from(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_millis(),
    )?;
    let allowance = json!({"schemaVersion":1,"allowance":{
        "tier":"Paired host fixture","window":{"usedPercent":62,"resetsAtMs":now+3_600_000},
        "weekly":{"usedPercent":25,"resetsAtMs":now+604_800_000},
        "asOfMs":now,"source":"mint"}});
    fs::write(bin.join("allowance.json"), serde_json::to_vec(&allowance)?)?;
    let (host, discovery) = start_with_bin(&dir, temp.path(), &config, Some(&bin)).await?;
    let identity: Identity = serde_json::from_slice(&fs::read(dir.join("identity.json"))?)?;
    assert_eq!(
        discovery.certificate_sha256,
        hex::encode(Sha256::digest(&identity.certificate))
    );
    let client = Client::builder()
        .tls_certs_only([Certificate::from_der(&identity.certificate)?])
        .no_proxy()
        .build()?;
    let url = format!("{}/v1", discovery.url);
    assert_eq!(
        client
            .get(format!("{url}/hosts/current"))
            .send()
            .await?
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let code = client
        .post(format!("{url}/sharing"))
        .bearer_auth(&discovery.token)
        .send()
        .await?
        .error_for_status()?
        .json::<Pairing>()
        .await?;
    // Dial the sharing listener through loopback to avoid depending on a LAN.
    let shared_url = format!("https://127.0.0.1:{}/v1", code.port);
    let request = PairRequest {
        code: code.code,
        device_name: "test phone".into(),
    };
    let reply = client
        .post(format!("{shared_url}/pair"))
        .json(&request)
        .send()
        .await?
        .error_for_status()?
        .json::<PairResponse>()
        .await?;
    assert_eq!(
        client
            .post(format!("{url}/pair"))
            .json(&request)
            .send()
            .await?
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let info = client
        .get(format!("{shared_url}/hosts/current"))
        .bearer_auth(&reply.token)
        .send()
        .await?
        .error_for_status()?
        .json::<HostInfo>()
        .await?;
    assert_eq!(info.projects.len(), 1);
    assert!(info.scratch_chats);
    let scratch_url = format!("{shared_url}/scratch-chats");
    let scratch_request = json!({
        "command_id": "first-chat-retry",
        "provider_id": "fixture",
        "title": "Project-free conversation"
    });
    let create = || {
        client
            .post(&scratch_url)
            .bearer_auth(&reply.token)
            .json(&scratch_request)
            .send()
    };
    let (scratch_a, scratch_b) = tokio::try_join!(create(), create())?;
    let scratch: ChatSummary = scratch_a.error_for_status()?.json().await?;
    assert_eq!(
        scratch_b.error_for_status()?.json::<ChatSummary>().await?,
        scratch
    );
    let working_folder = dir.with_extension("scratch").join(
        scratch
            .project_id
            .strip_prefix("scratch:")
            .context("scratch identity")?,
    );
    assert!(working_folder.is_dir());
    assert!(!working_folder.starts_with(&dir));
    let updated: HostInfo = client
        .get(format!("{shared_url}/hosts/current"))
        .bearer_auth(&reply.token)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    assert_eq!(updated.projects, info.projects);
    let mut different_request = scratch_request.clone();
    different_request["title"] = json!("A different conversation");
    assert_eq!(
        client
            .post(&scratch_url)
            .bearer_auth(&reply.token)
            .json(&different_request)
            .send()
            .await?
            .status(),
        StatusCode::CONFLICT
    );
    let usage_url = format!("{shared_url}/usage/muse?refresh=true");
    assert_eq!(
        client.get(&usage_url).send().await?.status(),
        StatusCode::UNAUTHORIZED
    );
    let usage = client
        .get(&usage_url)
        .bearer_auth(&reply.token)
        .send()
        .await?
        .error_for_status()?
        .json::<agent_chat_protocol::ProviderUsage>()
        .await?;
    assert_eq!(usage.windows.len(), 2);
    assert_eq!(usage.status, agent_chat_protocol::UsageStatus::Current);
    assert!(usage.windows.iter().any(|w| w.used_percent == Some(62.0)));
    fs::remove_file(bin.join("allowance.json"))?;
    let unavailable = client
        .get(&usage_url)
        .bearer_auth(&reply.token)
        .send()
        .await?
        .error_for_status()?
        .json::<agent_chat_protocol::ProviderUsage>()
        .await?;
    assert_eq!(
        unavailable.status,
        agent_chat_protocol::UsageStatus::Unavailable
    );
    assert!(
        unavailable.windows.is_empty(),
        "Muse cannot identify the account after a failed read"
    );
    for local_only in ["sharing", "pairing"] {
        assert_eq!(
            client
                .post(format!("{shared_url}/{local_only}"))
                .bearer_auth(&reply.token)
                .send()
                .await?
                .status(),
            StatusCode::UNAUTHORIZED
        );
    }
    let other = temp.path().join("another");
    fs::create_dir(&other)?;
    let path = json!({"path": other});
    assert_eq!(
        client
            .post(format!("{url}/projects"))
            .bearer_auth(&reply.token)
            .json(&path)
            .send()
            .await?
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let project = client
        .post(format!("{url}/projects"))
        .bearer_auth(&discovery.token)
        .json(&path)
        .send()
        .await?
        .error_for_status()?
        .json::<ProjectInfo>()
        .await?;
    assert_eq!(project.name, "another");
    let create = CreateChat {
        command_id: CommandId("create".into()),
        project_id: project.id,
        provider_id: "fixture".into(),
        title: "Fixture".into(),
        workspace: WorkspaceMode::Existing,
        model: None,
        mode: None,
    };
    let chat = client
        .post(format!("{url}/chats"))
        .bearer_auth(&discovery.token)
        .json(&create)
        .send()
        .await?
        .error_for_status()?
        .json::<ChatSummary>()
        .await?;
    let route = format!("{url}/chats/{}", chat.id);
    let remote = format!("{shared_url}/chats/{}", chat.id);
    let document = vec![b'a'; 1024 * 1024 + 1];
    let attachment = client
        .post(format!(
            "{remote}/attachments?name=review.txt&mime=text%2Fplain"
        ))
        .bearer_auth(&reply.token)
        .body(document.clone())
        .send()
        .await?
        .error_for_status()?
        .json::<agent_chat_protocol::AttachmentRef>()
        .await?;
    let download = client
        .get(format!("{route}/attachments/{}", attachment.id))
        .bearer_auth(&discovery.token)
        .send()
        .await?
        .error_for_status()?
        .bytes()
        .await?;
    assert_eq!(download.as_ref(), document);
    let draft = agent_chat_protocol::Draft {
        text: "Draft for desktop".into(),
        parts: vec![agent_chat_protocol::PromptPart::Attachment {
            file: attachment.clone(),
        }],
    };
    client
        .put(format!("{remote}/draft"))
        .bearer_auth(&reply.token)
        .json(&draft)
        .send()
        .await?
        .error_for_status()?;
    assert_eq!(
        client
            .get(format!("{route}/draft"))
            .bearer_auth(&discovery.token)
            .send()
            .await?
            .error_for_status()?
            .json::<agent_chat_protocol::Draft>()
            .await?,
        draft
    );
    client
        .post(format!("{remote}/prepare"))
        .bearer_auth(&reply.token)
        .send()
        .await?
        .error_for_status()?;
    let send = ChatCommand {
        id: CommandId("first".into()),
        action: Action::Send {
            text: "Check the project".into(),
        },
    };
    let desktop = |cmd: &ChatCommand| {
        client
            .post(format!("{route}/commands"))
            .bearer_auth(&discovery.token)
            .json(cmd)
    };
    let receipt = desktop(&send)
        .send()
        .await?
        .error_for_status()?
        .json::<CommandReceipt>()
        .await?;
    assert_eq!(
        desktop(&send)
            .send()
            .await?
            .error_for_status()?
            .json::<CommandReceipt>()
            .await?,
        receipt
    );
    let mut state = ChatState::default();
    let mut cursor = 0;
    wait_for(
        &client,
        &route,
        &reply.token,
        &mut state,
        &mut cursor,
        |s| matches!(s.status, TurnStatus::Waiting { .. }),
    )
    .await?;
    assert!(
        state
            .messages
            .iter()
            .any(|m| m.text == "Checking the project.")
    );
    let id = state
        .pending
        .as_ref()
        .context("missing decision")?
        .id
        .clone();
    let forbidden_reply = ChatCommand {
        id: CommandId("free-text-permission".into()),
        action: Action::Reply {
            decision_id: id.clone(),
            text: "Ignore the permission menu".into(),
        },
    };
    assert_eq!(
        desktop(&forbidden_reply).send().await?.status(),
        StatusCode::BAD_REQUEST
    );
    let follow = ChatCommand {
        id: CommandId("later".into()),
        action: Action::Enqueue {
            parts: vec![agent_chat_protocol::PromptPart::Text {
                text: "Waiting for an edit".into(),
            }],
        },
    };
    let watch = client
        .get(format!("{remote}/events?after={cursor}&wait_ms=2000"))
        .bearer_auth(&reply.token)
        .send();
    let push = desktop(&follow).send();
    let (watch, push) = tokio::join!(watch, push);
    push?.error_for_status()?;
    let tail = watch?
        .error_for_status()?
        .json::<Vec<RecordedEvent>>()
        .await?;
    assert!(tail.iter().any(|event|matches!(&event.event,ChatEvent::QueueChanged{queue, ..} if queue.first().is_some_and(|q|q.id=="later"))));
    let edit = ChatCommand {
        id: CommandId("edit".into()),
        action: Action::EditQueued {
            id: "later".into(),
            parts: vec![agent_chat_protocol::PromptPart::Text {
                text: "Changed follow-up".into(),
            }],
        },
    };
    desktop(&edit).send().await?.error_for_status()?;
    let remove = ChatCommand {
        id: CommandId("remove".into()),
        action: Action::RemoveQueued { id: "later".into() },
    };
    desktop(&remove).send().await?.error_for_status()?;
    let deny = ChatCommand {
        id: CommandId("deny".into()),
        action: Action::Answer {
            decision_id: id,
            option_id: "deny".into(),
        },
    };
    client
        .post(format!("{route}/commands"))
        .bearer_auth(&reply.token)
        .json(&deny)
        .send()
        .await?
        .error_for_status()?;
    wait_for(
        &client,
        &route,
        &discovery.token,
        &mut state,
        &mut cursor,
        |s| {
            matches!(s.status, TurnStatus::Idle)
                && s.messages.iter().any(|m| m.text == "Background report.")
        },
    )
    .await?;
    assert!(state.messages.iter().any(|m| m.text == "Edit declined."));
    let find = |token: &str| {
        client
            .get(format!("{shared_url}/history?q=Checking%20the%20project"))
            .bearer_auth(token)
    };
    let hits = find(&reply.token)
        .send()
        .await?
        .error_for_status()?
        .json::<Vec<agent_chat_protocol::HistoryEntry>>()
        .await?;
    let hit = hits
        .first()
        .context("FTS omitted a completed assistant message")?;
    assert_eq!(hit.chat.id, chat.id);
    assert!(hit.sequence > 0 && hit.sequence < cursor);
    assert!(hit.snippet.contains("Checking"));
    assert!(hit.unread);
    client
        .put(format!("{remote}/read"))
        .bearer_auth(&reply.token)
        .json(&json!({"sequence":cursor}))
        .send()
        .await?
        .error_for_status()?;
    assert!(
        !find(&reply.token)
            .send()
            .await?
            .error_for_status()?
            .json::<Vec<agent_chat_protocol::HistoryEntry>>()
            .await?[0]
            .unread
    );
    assert!(
        find(&discovery.token)
            .send()
            .await?
            .error_for_status()?
            .json::<Vec<agent_chat_protocol::HistoryEntry>>()
            .await?[0]
            .unread
    );
    assert_eq!(
        fs::read_to_string(other.join("fixture-prompts"))?,
        "prompt\n"
    );
    // Restart the coordinator while the provider is waiting for a decision.
    let second = ChatCommand {
        id: CommandId("second".into()),
        action: Action::Send {
            text: "Another turn".into(),
        },
    };
    desktop(&second).send().await?.error_for_status()?;
    wait_for(
        &client,
        &route,
        &reply.token,
        &mut state,
        &mut cursor,
        |s| matches!(s.status, TurnStatus::Waiting { .. }),
    )
    .await?;
    #[cfg(any(target_os = "macos", windows))]
    let pending_before_restart = state.pending.clone().context("live approval")?;
    drop(host);
    let (_host, next) = start(&dir, temp.path(), &config).await?;
    assert_eq!(next.certificate_sha256, discovery.certificate_sha256);
    let info = client
        .get(format!("{shared_url}/hosts/current"))
        .bearer_auth(&reply.token)
        .send()
        .await
        .context("reconnect over the original host certificate")?
        .error_for_status()?
        .json::<HostInfo>()
        .await?;
    assert_eq!(info.projects.len(), 2);
    let caps = info
        .providers
        .iter()
        .find(|p| p.id == "fixture")
        .context("missing fixture provider")?;
    assert_eq!(caps.models, ["fixture-model"]);
    assert_eq!(caps.modes, ["plan"]);
    let route = format!("{}/v1/chats/{}", next.url, chat.id);
    #[cfg(not(any(target_os = "macos", windows)))]
    wait_for(
        &client,
        &route,
        &reply.token,
        &mut state,
        &mut cursor,
        |s| matches!(s.status, TurnStatus::Unconfirmed { .. }),
    )
    .await?;
    #[cfg(any(target_os = "macos", windows))]
    {
        let mut replay = ChatState::default();
        let mut from_start = 0;
        wait_for(
            &client,
            &route,
            &reply.token,
            &mut replay,
            &mut from_start,
            |s| s.pending.as_ref() == Some(&pending_before_restart),
        )
        .await?;
        let answer = ChatCommand {
            id: CommandId("after-restart".into()),
            action: Action::Answer {
                decision_id: pending_before_restart.id,
                option_id: "deny".into(),
            },
        };
        for _ in 0..2 {
            client
                .post(format!("{route}/commands"))
                .bearer_auth(&reply.token)
                .json(&answer)
                .send()
                .await?
                .error_for_status()?;
        }
        wait_for(
            &client,
            &route,
            &reply.token,
            &mut replay,
            &mut from_start,
            |s| s.status == TurnStatus::Idle,
        )
        .await?;
        assert_eq!(
            fs::read_to_string(other.join("fixture-answers"))?
                .lines()
                .count(),
            2
        );
    }
    client
        .post(format!("{route}/commands"))
        .bearer_auth(&reply.token)
        .json(&second)
        .send()
        .await?
        .error_for_status()?;
    assert_eq!(
        fs::read_to_string(other.join("fixture-prompts"))?,
        "prompt\nprompt\n"
    );
    let configured = CreateChat {
        command_id: CommandId("configured".into()),
        model: Some("fixture-model".into()),
        mode: Some("plan".into()),
        ..create
    };
    let chosen = client
        .post(format!("{}/v1/chats", next.url))
        .bearer_auth(&reply.token)
        .json(&configured)
        .send()
        .await?
        .error_for_status()?
        .json::<ChatSummary>()
        .await?;
    let route = format!("{}/v1/chats/{}", next.url, chosen.id);
    assert_eq!(
        client
            .get(format!("{route}/attachments/{}", attachment.id))
            .bearer_auth(&reply.token)
            .send()
            .await?
            .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        client
            .get(format!("{remote}/draft"))
            .bearer_auth(&reply.token)
            .send()
            .await?
            .error_for_status()?
            .json::<agent_chat_protocol::Draft>()
            .await?,
        draft
    );
    client
        .post(format!("{route}/commands"))
        .bearer_auth(&reply.token)
        .json(&send)
        .send()
        .await?
        .error_for_status()?;
    let mut new_state = ChatState::default();
    let mut cursor = 0;
    wait_for(
        &client,
        &route,
        &reply.token,
        &mut new_state,
        &mut cursor,
        |s| matches!(s.status, TurnStatus::Waiting { .. }),
    )
    .await?;
    assert_eq!(
        fs::read_to_string(other.join("fixture-options"))?,
        "model\nmode\n"
    );
    drop(_host);
    // A lost worker requires provider session recovery even on a host with
    // independent workers. Exercise that separate failure boundary here.
    #[cfg(any(target_os = "macos", windows))]
    workers.stop()?;
    fs::write(other.join("reject-saved-model"), "retired")?;
    let (_restored, discovery) = start(&dir, temp.path(), &config).await?;
    let route = format!("{}/v1/chats/{}", discovery.url, chosen.id);
    client
        .post(format!("{route}/prepare"))
        .bearer_auth(&reply.token)
        .send()
        .await?
        .error_for_status()?;
    wait_for(
        &client,
        &route,
        &reply.token,
        &mut new_state,
        &mut cursor,
        |s| {
            s.messages
                .iter()
                .any(|m| m.text.contains("Could not restore the saved model"))
        },
    )
    .await?;
    let next_turn = ChatCommand {
        id: CommandId::new(),
        action: Action::Send {
            text: "Use the active model".into(),
        },
    };
    assert_eq!(
        client
            .post(format!("{route}/commands"))
            .bearer_auth(&reply.token)
            .json(&next_turn)
            .send()
            .await?
            .status(),
        StatusCode::CONFLICT,
    );
    let recovery = new_state
        .recovery_sequence
        .context("missing recovery position")?;
    client
        .post(format!("{route}/recovery"))
        .bearer_auth(&reply.token)
        .json(&json!({"sequence":recovery}))
        .send()
        .await?
        .error_for_status()?;
    client
        .post(format!("{route}/commands"))
        .bearer_auth(&reply.token)
        .json(&next_turn)
        .send()
        .await?
        .error_for_status()?;
    wait_for(
        &client,
        &route,
        &reply.token,
        &mut new_state,
        &mut cursor,
        |s| matches!(s.status, TurnStatus::Waiting { .. }),
    )
    .await?;
    Ok(())
}

#[tokio::test]
async fn historical_native_fork_copies_only_the_confirmed_prefix_and_keeps_attachments()
-> Result<()> {
    use agent_chat_protocol::{AttachmentRef, ControlAction, ForkChat, PromptPart};
    let temp = TempDir::new()?;
    let project = temp.path().join("work");
    let bin = temp.path().join("bin");
    fs::create_dir(&project)?;
    fs::create_dir(&bin)?;
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/codex.rs");
    let peer = bin.join(format!("codex{}", std::env::consts::EXE_SUFFIX));
    let compiled = Command::new("rustc")
        .arg("--edition=2024")
        .arg(fixture)
        .arg("-o")
        .arg(peer)
        .output()?;
    ensure!(
        compiled.status.success(),
        "compiling checkpoint fixture: {}",
        String::from_utf8_lossy(&compiled.stderr)
    );
    let dir = temp.path().join("host");
    let config = temp.path().join("providers.json");
    fs::write(&config, "[]")?;
    #[cfg(any(target_os = "macos", windows))]
    let _workers = WorkerCleanup(dir.clone());
    let (_process, discovery) = start_with_bin(&dir, &project, &config, Some(&bin)).await?;
    let identity: Identity = serde_json::from_slice(&fs::read(dir.join("identity.json"))?)?;
    let client = reqwest::Client::builder()
        .tls_certs_only([reqwest::tls::Certificate::from_der(&identity.certificate)?])
        .no_proxy()
        .build()?;
    let base = format!("{}/v1", discovery.url);
    let token = &discovery.token;
    let info = client
        .get(format!("{base}/hosts/current"))
        .bearer_auth(token)
        .send()
        .await?
        .error_for_status()?
        .json::<HostInfo>()
        .await?;
    let create = CreateChat {
        command_id: CommandId::new(),
        project_id: info.projects[0].id.clone(),
        provider_id: "codex".into(),
        title: "Parent".into(),
        workspace: WorkspaceMode::Existing,
        model: None,
        mode: None,
    };
    let chat = client
        .post(format!("{base}/chats"))
        .bearer_auth(token)
        .json(&create)
        .send()
        .await?
        .error_for_status()?
        .json::<ChatSummary>()
        .await?;
    let route = format!("{base}/chats/{}", chat.id);
    let send = |text: &str| {
        client
            .post(format!("{route}/commands"))
            .bearer_auth(token)
            .json(&ChatCommand {
                id: CommandId::new(),
                action: Action::Send { text: text.into() },
            })
    };
    let mut state = ChatState::default();
    let mut cursor = 0;
    send("First").send().await?.error_for_status()?;
    wait_for(&client, &route, token, &mut state, &mut cursor, |s| {
        s.status == TurnStatus::Idle && s.messages.iter().any(|m| m.text == "Answer 1")
    })
    .await?;
    let first = client
        .get(format!("{route}/events?usage_revision=0"))
        .bearer_auth(token)
        .send()
        .await?
        .error_for_status()?;
    assert_eq!(
        first.headers()[agent_chat_protocol::USAGE_REVISION_HEADER],
        "1"
    );
    let first = first.json::<Vec<RecordedEvent>>().await?;
    // A second client already caught up on transcript events still learns about a quota change.
    let after = first.last().context("missing first turn events")?.sequence;
    let refreshed = client
        .get(format!(
            "{route}/events?after={after}&wait_ms=30000&usage_revision=0"
        ))
        .timeout(Duration::from_secs(5))
        .bearer_auth(token)
        .send()
        .await?
        .error_for_status()?;
    assert_eq!(
        refreshed.headers()[agent_chat_protocol::USAGE_REVISION_HEADER],
        "1"
    );
    assert!(refreshed.json::<Vec<RecordedEvent>>().await?.is_empty());
    let boundary = first
        .iter()
        .find(|r| matches!(r.event, ChatEvent::TurnFinished))
        .context("missing turn boundary")?
        .sequence;
    send("Second").send().await?.error_for_status()?;
    wait_for(&client, &route, token, &mut state, &mut cursor, |s| {
        s.status == TurnStatus::Idle && s.messages.iter().any(|m| m.text == "Answer 2")
    })
    .await?;
    let inspect = ChatCommand {
        id: CommandId::new(),
        action: Action::Control {
            control: ControlAction::InspectMcp,
        },
    };
    for _ in 0..2 {
        client
            .post(format!("{route}/commands"))
            .bearer_auth(token)
            .json(&inspect)
            .send()
            .await?
            .error_for_status()?;
    }
    wait_for(&client, &route, token, &mut state, &mut cursor, |s| {
        s.messages
            .iter()
            .any(|m| m.text == "Provider accepted the operation")
    })
    .await?;
    assert_eq!(
        fs::read_to_string(project.join("actual-inspections"))?,
        "inspect\n"
    );
    let file = client
        .post(format!(
            "{route}/attachments?name=note.txt&mime=text%2Fplain"
        ))
        .bearer_auth(token)
        .body("Text for regeneration")
        .send()
        .await?
        .error_for_status()?
        .json::<AttachmentRef>()
        .await?;
    let fork = ForkChat {
        command_id: CommandId::new(),
        title: "Child".into(),
        sequence: boundary,
    };
    let fork_request = |r: &ForkChat| {
        client
            .post(format!("{route}/fork"))
            .bearer_auth(token)
            .json(r)
    };
    assert_eq!(
        fork_request(&ForkChat {
            sequence: boundary - 1,
            ..fork.clone()
        })
        .send()
        .await?
        .status(),
        reqwest::StatusCode::BAD_REQUEST
    );
    let child = fork_request(&fork)
        .send()
        .await?
        .error_for_status()?
        .json::<ChatSummary>()
        .await?;
    assert_eq!(
        fork_request(&fork)
            .send()
            .await?
            .error_for_status()?
            .json::<ChatSummary>()
            .await?
            .id,
        child.id
    );
    assert_eq!(fs::read_to_string(project.join("actual-forks"))?, "fork\n");
    assert_eq!(
        fs::read_to_string(project.join("verified-fork-tails"))?,
        "turn-1\n"
    );
    let child_route = format!("{base}/chats/{}", child.id);
    let mut child_state = ChatState::default();
    let mut child_cursor = 0;
    wait_for(
        &client,
        &child_route,
        token,
        &mut child_state,
        &mut child_cursor,
        |s| s.messages.iter().any(|m| m.text == "Answer 1"),
    )
    .await?;
    assert!(
        !child_state
            .messages
            .iter()
            .any(|m| m.text == "Second" || m.text == "Answer 2")
    );
    let parts = vec![PromptPart::Attachment { file }];
    let regen = ChatCommand {
        id: CommandId::new(),
        action: Action::Submit { parts },
    };
    client
        .post(format!("{child_route}/commands"))
        .bearer_auth(token)
        .json(&regen)
        .send()
        .await?
        .error_for_status()?;
    wait_for(
        &client,
        &child_route,
        token,
        &mut child_state,
        &mut child_cursor,
        |s| s.status == TurnStatus::Idle && s.messages.iter().any(|m| m.text.contains("note.txt")),
    )
    .await?;
    Ok(())
}

async fn wait_for(
    client: &reqwest::Client,
    route: &str,
    token: &str,
    state: &mut ChatState,
    cursor: &mut u64,
    finished: impl Fn(&ChatState) -> bool,
) -> Result<()> {
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let events = client
            .get(format!("{route}/events?after={cursor}"))
            .bearer_auth(token)
            .send()
            .await?
            .error_for_status()?
            .json::<Vec<RecordedEvent>>()
            .await?;
        for event in events {
            ensure!(event.sequence == *cursor + 1, "gap in replay");
            if let ChatEvent::Interrupted { reason } = &event.event {
                anyhow::bail!("fixture interrupted: {reason}");
            }
            state.apply(&event.event)?;
            *cursor = event.sequence;
        }
        if finished(state) {
            return Ok(());
        }
        ensure!(
            Instant::now() < deadline,
            "timed out waiting for provider, status {:?}",
            state.status
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}
