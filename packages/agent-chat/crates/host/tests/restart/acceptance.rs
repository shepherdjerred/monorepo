//! The witness for offline execution is the durable database while no HTTP server exists.
use super::*;
use agent_chat_protocol::{ChatId, PromptPart};
use std::path::PathBuf;
#[path = "messaging.rs"]
mod messaging;

struct Fixture {
    root: TempDir,
    project: PathBuf,
    config: PathBuf,
}

impl Fixture {
    fn new() -> Result<Self> {
        let root = TempDir::new()?;
        let project = root.path().join("project");
        fs::create_dir(&project)?;
        let peer = root
            .path()
            .join(format!("peer{}", std::env::consts::EXE_SUFFIX));
        let compiled = Command::new("rustc")
            .arg("--edition=2024")
            .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/acp.rs"))
            .arg("-o")
            .arg(&peer)
            .status()?;
        ensure!(
            compiled.success(),
            "could not compile approval and queue fixture"
        );
        let config = root.path().join("providers.json");
        fs::write(
            &config,
            serde_json::to_vec(&json!([{"id":"fixture","name":"Scripted ACP","command":peer}]))?,
        )?;
        Ok(Self {
            root,
            project,
            config,
        })
    }
}

struct Client {
    http: reqwest::Client,
    host: Discovery,
}

impl Client {
    fn connect(dir: &Path) -> Result<Self> {
        let identity: Identity = serde_json::from_slice(&fs::read(dir.join("identity.json"))?)?;
        let host = serde_json::from_slice(&fs::read(dir.join("connection.json"))?)?;
        let http = reqwest::Client::builder()
            .no_proxy()
            .tls_certs_only([reqwest::tls::Certificate::from_der(&identity.certificate)?])
            .build()?;
        Ok(Self { http, host })
    }
    fn url(&self, path: &str) -> String {
        format!("{}/v1/{path}", self.host.url)
    }
    async fn chat(&self, title: &str) -> Result<ChatId> {
        let info = self
            .http
            .get(self.url("hosts/current"))
            .bearer_auth(&self.host.token)
            .send()
            .await?
            .error_for_status()?
            .json::<HostInfo>()
            .await?;
        let request = CreateChat {
            command_id: CommandId::new(),
            project_id: info.projects.first().context("fixture project")?.id.clone(),
            provider_id: "fixture".into(),
            title: title.into(),
            workspace: WorkspaceMode::Existing,
            model: None,
            mode: None,
        };
        Ok(self
            .http
            .post(self.url("chats"))
            .bearer_auth(&self.host.token)
            .json(&request)
            .send()
            .await?
            .error_for_status()?
            .json::<ChatSummary>()
            .await?
            .id)
    }
    async fn command(&self, chat: &ChatId, cmd: &ChatCommand) -> Result<CommandReceipt> {
        let response = self
            .http
            .post(self.url(&format!("chats/{chat}/commands")))
            .bearer_auth(&self.host.token)
            .json(cmd)
            .send()
            .await?;
        if !response.status().is_success() {
            let code = response.status();
            let error: agent_chat_protocol::ErrorResponse = response.json().await?;
            anyhow::bail!("chat {chat}, command {}: {code} {}", cmd.id, error.message);
        }
        Ok(response.json().await?)
    }
    async fn submit(&self, chat: &ChatId, text: &str) -> Result<CommandReceipt> {
        self.command(
            chat,
            &ChatCommand {
                id: CommandId::new(),
                action: Action::Send { text: text.into() },
            },
        )
        .await
    }
    async fn queue(&self, chat: &ChatId) -> Result<()> {
        self.command(
            chat,
            &ChatCommand {
                id: CommandId::new(),
                action: Action::Enqueue {
                    parts: vec![PromptPart::Text {
                        text: "gate-second".into(),
                    }],
                },
            },
        )
        .await?;
        Ok(())
    }
    async fn state_when(
        &self,
        chat: &ChatId,
        done: impl Fn(&ChatState) -> bool,
    ) -> Result<ChatState> {
        let mut state = ChatState::default();
        wait_for(
            &self.http,
            &self.url(&format!("chats/{chat}")),
            &self.host.token,
            &mut state,
            &mut 0,
            done,
        )
        .await?;
        Ok(state)
    }

    async fn worker(&self, chat: &ChatId) -> Result<agent_chat_protocol::WorkerStatus> {
        Ok(self
            .http
            .get(self.url(&format!("chats/{chat}/worker")))
            .bearer_auth(&self.host.token)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?)
    }
    async fn worker_pids(&self) -> Result<std::collections::BTreeMap<String, u32>> {
        #[derive(Deserialize)]
        struct Runtime {
            workers: Vec<Live>,
        }
        #[derive(Deserialize)]
        struct Live {
            chat_id: ChatId,
            pid: u32,
        }
        let runtime: Runtime = self
            .http
            .get(self.url("runtime"))
            .bearer_auth(&self.host.token)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        Ok(runtime
            .workers
            .into_iter()
            .map(|worker| (worker.chat_id.0, worker.pid))
            .collect())
    }
}

async fn offline_completion(dir: &Path, chat: &ChatId, project: &Path) -> Result<()> {
    fs::write(project.join("gate-first.release"), "")?;
    let db = rusqlite::Connection::open_with_flags(
        dir.join("host.sqlite3"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?;
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let finished: u32 = db.query_row(
            "SELECT COUNT(*) FROM events WHERE chat=?1 AND json_extract(body,'$.type')='turn_finished'",
            [&chat.0],
            |row| row.get(0),
        )?;
        if finished == 2 {
            break;
        }
        ensure!(
            Instant::now() < deadline,
            "worker did not finish both turns while daemon was offline (finished {finished})"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let pid = fs::read_to_string(project.join("gate-first.started"))?;
    assert_eq!(pid.lines().count(), 1);
    assert_eq!(
        fs::read_to_string(project.join("gate-second.started"))?,
        pid
    );
    Ok(())
}

#[tokio::test]
async fn worker_finishes_a_turn_and_its_queue_without_the_host() -> Result<()> {
    let f = Fixture::new()?;
    let dir = f.root.path().join("host");
    let _workers = WorkerCleanup(dir.clone());
    let (daemon, _) = start(&dir, &f.project, &f.config).await?;
    let client = Client::connect(&dir)?;
    let chat = client.chat("Offline queue").await?;
    client.submit(&chat, "gate-first").await?;
    client.queue(&chat).await?;
    drop(daemon);
    offline_completion(&dir, &chat, &f.project).await?;
    let (replacement, _) = start(&dir, &f.project, &f.config).await?;
    let client = Client::connect(&dir)?;
    let restored = client
        .state_when(&chat, |s| {
            s.status == TurnStatus::Idle && s.checkpoints.len() == 2
        })
        .await?;
    assert!(restored.queue.is_empty());
    assert_eq!(
        restored
            .messages
            .iter()
            .filter(|m| m.text == "Finished gate-second")
            .count(),
        1
    );
    client.submit(&chat, "Ask for a decision").await?;
    let decision = client
        .state_when(&chat, |s| s.pending.is_some())
        .await?
        .pending
        .context("fixture decision")?;
    let answer = ChatCommand {
        id: CommandId::new(),
        action: Action::Answer {
            decision_id: decision.id,
            option_id: "deny".into(),
        },
    };
    let receipt = client.command(&chat, &answer).await?;
    drop(replacement);
    let (_replacement, _) = start(&dir, &f.project, &f.config).await?;
    let client = Client::connect(&dir)?;
    assert_eq!(client.command(&chat, &answer).await?, receipt);
    client
        .state_when(&chat, |s| s.checkpoints.len() == 3)
        .await?;
    assert_eq!(
        fs::read_to_string(f.project.join("fixture-answers"))?
            .lines()
            .count(),
        1
    );
    Ok(())
}

#[tokio::test]
async fn losing_one_worker_preserves_a_neighboring_approval() -> Result<()> {
    let fixture = Fixture::new()?;
    let dir = fixture.root.path().join("host");
    let _workers = WorkerCleanup(dir.clone());
    let (_daemon, _) = start(&dir, &fixture.project, &fixture.config).await?;
    let client = Client::connect(&dir)?;
    let lost = client.chat("Interrupted chat").await?;
    let neighbor = client.chat("Neighboring approval").await?;
    client.submit(&lost, "gate-first").await?;
    client.submit(&neighbor, "Ask for approval").await?;
    let pending = client
        .state_when(&neighbor, |s| s.pending.is_some())
        .await?
        .pending;
    let deadline = Instant::now() + Duration::from_secs(10);
    while !fixture.project.join("gate-first.started").is_file() {
        ensure!(
            Instant::now() < deadline,
            "provider never received the prompt"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let original = client.worker_pids().await?;
    let pid = original
        .get(&lost.0)
        .context("worker for isolated test chat")?;
    ensure!(
        *pid > 1 && original.len() == 2,
        "unexpected test worker inventory"
    );
    #[cfg(windows)]
    let status = Command::new("taskkill")
        .args(["/F", "/PID", &pid.to_string()])
        .status()?;
    #[cfg(target_os = "macos")]
    let status = Command::new("/bin/kill")
        .args(["-KILL", &pid.to_string()])
        .status()?;
    ensure!(status.success(), "could not interrupt test worker");
    client
        .state_when(&lost, |s| {
            matches!(s.status, TurnStatus::Unconfirmed { .. })
        })
        .await?;
    let restored = client.worker_pids().await?;
    assert_ne!(original.get(&lost.0), restored.get(&lost.0));
    assert_eq!(original.get(&neighbor.0), restored.get(&neighbor.0));
    assert_eq!(
        client
            .state_when(&neighbor, |s| s.pending.is_some())
            .await?
            .pending,
        pending
    );
    assert_eq!(
        fs::read_to_string(fixture.project.join("gate-first.started"))?
            .lines()
            .count(),
        1
    );
    Ok(())
}

struct Install<'a> {
    fixture: &'a Fixture,
    root: PathBuf,
    package: PathBuf,
    bundle: PathBuf,
    closed: bool,
}

impl Install<'_> {
    fn close_gui(&self) -> Result<()> {
        let status = Command::new(&self.package)
            .args(["stop", "--gui-only", "--profile-root"])
            .arg(&self.root)
            .status()?;
        ensure!(status.success(), "could not close the isolated GUI");
        Ok(())
    }
    fn stop_coordinator(&self) -> Result<()> {
        let status = Command::new(&self.package)
            .arg("stop")
            .arg("--coordinator-only")
            .arg("--profile-root")
            .arg(&self.root)
            .status()?;
        ensure!(status.success(), "could not unload isolated daemon");
        Ok(())
    }
    fn update(&self, build: &str) -> Result<()> {
        #[cfg(target_os = "macos")]
        let mut installer = {
            let mut command = Command::new(&self.package);
            command.arg("update").arg("--bundle").arg(&self.bundle);
            command
        };
        #[cfg(windows)]
        let mut installer = Command::new(&self.bundle);
        let result = installer
            .arg("--launch")
            .arg("--profile-root")
            .arg(&self.root)
            .arg("--providers")
            .arg(&self.fixture.config)
            .arg("--project")
            .arg(&self.fixture.project)
            .arg("--build-id")
            .arg(build)
            .status()?;
        ensure!(result.success(), "packaged update {build} failed");
        Ok(())
    }
    fn close(&mut self) -> Result<()> {
        let status = Command::new(&self.package)
            .arg("stop")
            .arg("--profile-root")
            .arg(&self.root)
            .status()?;
        ensure!(
            status.success(),
            "could not close the isolated packaged GUI and jobs"
        );
        self.closed = true;
        Ok(())
    }
}
impl Drop for Install<'_> {
    fn drop(&mut self) {
        if self.closed {
            return;
        }
        if let Err(error) = self.stop_coordinator() {
            eprintln!("development profile cleanup: {error}");
        }
        drop(WorkerCleanup(self.root.join("host")));
        if let Err(error) = self.close_gui() {
            eprintln!("isolated GUI cleanup: {error}");
        }
    }
}

#[tokio::test]
#[ignore = "requires the packaged app and a signed-in interactive desktop session"]
async fn two_packaged_updates_keep_three_live_chats_and_pin_old_workers() -> Result<()> {
    let fixture = Fixture::new()?;
    let mut install = Install {
        closed: false,
        fixture: &fixture,
        root: fixture.root.path().join("profile"),
        package: std::env::var_os("AGENT_CHAT_TEST_PACKAGE")
            .context("path to agent-chat-package")?
            .into(),
        bundle: std::env::var_os("AGENT_CHAT_TEST_BUNDLE")
            .context("path to packaged Agent Chat.app or AgentChat-Setup.exe")?
            .into(),
    };
    let dir = install.root.join("host");
    if let Some(baseline) = std::env::var_os("AGENT_CHAT_TEST_PREVIOUS_BUNDLE") {
        let candidate = std::mem::replace(&mut install.bundle, baseline.into());
        install.update("qa-v1")?;
        install.bundle = candidate;
    } else {
        install.update("qa-v1")?;
    }
    let client = Client::connect(&dir)?;
    let active = client.chat("Long command").await?;
    let waiting = client.chat("Approval").await?;
    let queued = client.chat("Queued follow-up").await?;
    client.submit(&active, "gate-command").await?;
    client.submit(&waiting, "Request approval").await?;
    client.submit(&queued, "gate-first").await?;
    client.queue(&queued).await?;
    let pending = client
        .state_when(&waiting, |s| s.pending.is_some())
        .await?
        .pending
        .context("offered approval")?;
    client
        .state_when(&active, |s| {
            s.status == TurnStatus::Idle
                && s.activity
                    .iter()
                    .any(|item| item.title == "Background command" && item.status == "in_progress")
        })
        .await?;
    let original_pids = client.worker_pids().await?;
    assert_eq!(original_pids.len(), 3);
    let original_build = client
        .worker(&active)
        .await?
        .worker_build
        .context("original worker build")?;
    for build in ["qa-v2", "qa-v3"] {
        if build == "qa-v3" {
            install.close_gui()?;
            install.stop_coordinator()?;
            offline_completion(&dir, &queued, &fixture.project).await?;
        }
        install.update(build)?;
        let next = Client::connect(&dir)?;
        assert_eq!(next.worker_pids().await?, original_pids);
        for chat in [&active, &waiting, &queued] {
            let worker = next.worker(chat).await?;
            assert!(worker.running);
            if chat != &queued || build == "qa-v2" {
                assert!(!worker.can_upgrade);
            }
            assert_eq!(
                worker.worker_build.as_deref(),
                Some(original_build.as_str())
            );
            assert_ne!(worker.available_build, original_build);
        }
        assert_eq!(
            next.state_when(&waiting, |s| s.pending.is_some())
                .await?
                .pending
                .as_ref(),
            Some(&pending)
        );
    }
    let client = Client::connect(&dir)?;
    let blocked = client
        .http
        .post(client.url(&format!("chats/{waiting}/worker/upgrade")))
        .bearer_auth(&client.host.token)
        .json(&agent_chat_protocol::UpgradeWorker {
            expected_build: original_build.clone(),
        })
        .send()
        .await?;
    assert_eq!(blocked.status(), reqwest::StatusCode::CONFLICT);
    let answer = ChatCommand {
        id: CommandId::new(),
        action: Action::Answer {
            decision_id: pending.id,
            option_id: "deny".into(),
        },
    };
    let receipt = client.command(&waiting, &answer).await?;
    assert_eq!(client.command(&waiting, &answer).await?, receipt);
    client
        .state_when(&waiting, |s| s.status == TurnStatus::Idle)
        .await?;
    assert_eq!(
        fs::read_to_string(fixture.project.join("fixture-answers"))?
            .lines()
            .count(),
        1
    );
    fs::write(fixture.project.join("gate-command.release"), "")?;
    client
        .state_when(&active, |s| {
            s.checkpoints.len() == 1
                && s.activity
                    .iter()
                    .any(|item| item.title == "Background command" && item.status == "completed")
        })
        .await?;
    assert_eq!(
        fs::read_to_string(fixture.project.join("gate-command.started"))?
            .lines()
            .count(),
        1
    );
    let child_pid = fs::read_to_string(fixture.project.join("background-child.started"))?;
    assert_eq!(child_pid.lines().count(), 1);
    assert_eq!(
        fs::read_to_string(fixture.project.join("background-child.finished"))?,
        child_pid
    );
    client
        .state_when(&queued, |s| {
            s.status == TurnStatus::Idle && s.checkpoints.len() == 2
        })
        .await?;
    let upgraded = client
        .http
        .post(client.url(&format!("chats/{queued}/worker/upgrade")))
        .bearer_auth(&client.host.token)
        .json(&agent_chat_protocol::UpgradeWorker {
            expected_build: original_build.clone(),
        })
        .send()
        .await?
        .error_for_status()?
        .json::<agent_chat_protocol::WorkerStatus>()
        .await?;
    assert_eq!(
        upgraded.worker_build.as_ref(),
        Some(&upgraded.available_build)
    );
    assert_eq!(
        client.worker(&active).await?.worker_build.as_ref(),
        Some(&original_build)
    );
    let pids = client.worker_pids().await?;
    assert_eq!(pids.get(&active.0), original_pids.get(&active.0));
    assert_eq!(pids.get(&waiting.0), original_pids.get(&waiting.0));
    assert_ne!(pids.get(&queued.0), original_pids.get(&queued.0));
    let fourth = client.chat("On new build").await?;
    client.submit(&fourth, "gate-second").await?;
    client
        .state_when(&fourth, |s| {
            s.checkpoints.len() == 1 && s.status == TurnStatus::Idle
        })
        .await?;
    let new_worker = client.worker(&fourth).await?;
    assert_eq!(new_worker.worker_build, Some(new_worker.available_build));
    assert_ne!(new_worker.worker_build, Some(original_build));
    install.close()
}
