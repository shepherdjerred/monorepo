//! Exercise two independent coordinators and the same CLI shipped with the workers.
use super::*;
use agent_chat_protocol::{AgentChatInfo, AgentMessage, LinkInvite, LinkPeer, LinkedHost};
use serde::de::DeserializeOwned;

fn ctl<T: DeserializeOwned>(binary: &Path, mailbox: &Path, args: &[&str]) -> Result<T> {
    let output = Command::new(binary)
        .env("AGENT_CHAT_MAILBOX_FILE", mailbox)
        .arg("--json")
        .args(args)
        .output()?;
    ensure!(
        output.status.success(),
        "agent-chatctl failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    Ok(serde_json::from_slice(&output.stdout)?)
}

#[tokio::test]
#[ignore = "requires built agent-chatctl in AGENT_CHAT_TEST_CTL"]
async fn two_linked_hosts_deliver_one_attributed_input_from_two_senders() -> Result<()> {
    let binary =
        PathBuf::from(std::env::var_os("AGENT_CHAT_TEST_CTL").context("set AGENT_CHAT_TEST_CTL")?);
    let origin = Fixture::new()?;
    let b = Fixture::new()?;
    let da = origin.root.path().join("state");
    let db = b.root.path().join("state");
    let (host_a, _) = start(&da, &origin.project, &origin.config).await?;
    let (host_b, _) = start(&db, &b.project, &b.config).await?;
    let _wa = WorkerCleanup(da.clone());
    let _wb = WorkerCleanup(db.clone());
    let a = Client::connect(&da)?;
    let client_b = Client::connect(&db)?;
    #[derive(serde::Deserialize)]
    struct Listener {
        port: u16,
    }
    let listener: Listener = a
        .http
        .post(a.url("messaging/listen"))
        .bearer_auth(&a.host.token)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    let alice = a.chat("Alice").await?;
    let bob = a.chat("Bob").await?;
    let dest = client_b.chat("Destination").await?;
    for chat in [&alice, &bob] {
        a.http
            .post(a.url(&format!("chats/{chat}/prepare")))
            .bearer_auth(&a.host.token)
            .send()
            .await?
            .error_for_status()?;
    }
    client_b.submit(&dest, "gate-first").await?;
    let invite: LinkInvite = client_b
        .http
        .post(client_b.url("messaging/invites"))
        .bearer_auth(&client_b.host.token)
        .json(&json!({}))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    let address = format!("{}/{}", invite.host_id, dest);
    let link = LinkPeer {
        url: format!("https://127.0.0.1:{}", invite.port),
        certificate_sha256: invite.certificate_sha256,
        code: invite.code,
        return_url: format!("https://127.0.0.1:{}", listener.port),
    };
    let _: LinkedHost = a
        .http
        .post(a.url("messaging/peers"))
        .bearer_auth(&a.host.token)
        .json(&link)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    let ma = da.join(format!("mailbox-{alice}.json"));
    let mb = da.join(format!("mailbox-{bob}.json"));
    let deadline = Instant::now() + Duration::from_secs(20);
    while !ma.exists() || !mb.exists() || !b.project.join("gate-first.started").exists() {
        ensure!(
            Instant::now() < deadline,
            "fixture sessions failed to initialize"
        );
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    let list: Vec<AgentChatInfo> = ctl(&binary, &ma, &["chats", "list"])?;
    ensure!(
        list.iter().any(|r| r.address == address),
        "missing linked chat"
    );
    let credential: serde_json::Value = serde_json::from_reader(fs::File::open(&ma)?)?;
    let scoped = credential["token"]
        .as_str()
        .context("missing scoped credential")?;
    let denied = a
        .http
        .post(a.url("messaging/invites"))
        .bearer_auth(scoped)
        .json(&json!({}))
        .send()
        .await?;
    assert_eq!(denied.status(), reqwest::StatusCode::UNAUTHORIZED);
    let message_args = [
        "message",
        "send",
        "--key",
        "first",
        "--queue",
        &address,
        "source-one",
    ];
    let one: AgentMessage = ctl(&binary, &ma, &message_args)?;
    let again: AgentMessage = ctl(&binary, &ma, &message_args)?;
    assert_eq!(one.id, again.id);
    let two: AgentMessage = ctl(
        &binary,
        &mb,
        &["message", "send", "--key", "second", &address, "source-two"],
    )?;
    assert_ne!(one.from, two.from);
    let failed = Command::new(&binary)
        .env("AGENT_CHAT_MAILBOX_FILE", &ma)
        .args(["message", "send", "--steer", &address, "must not arrive"])
        .output()?;
    assert!(!failed.status.success());
    // Wait for recipient-side acceptance before allowing the foreground to finish.
    let deadline = Instant::now() + Duration::from_secs(20);
    for receipt in [&one, &two] {
        let mailbox = if receipt.id == one.id { &ma } else { &mb };
        loop {
            let message: AgentMessage = ctl(&binary, mailbox, &["message", "status", &receipt.id])?;
            if message.status == agent_chat_protocol::MessageStatus::Queued {
                break;
            }
            ensure!(
                Instant::now() < deadline,
                "destination did not accept message: {:?}",
                message.status
            );
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
    fs::write(b.project.join("gate-first.release"), "go")?;
    client_b
        .state_when(&dest, |state| {
            state.status == TurnStatus::Idle
                && state
                    .activity
                    .iter()
                    .any(|item| item.body.contains("source-two"))
        })
        .await?;
    let inputs = fs::read_to_string(b.project.join("received-batches"))?;
    ensure!(
        inputs.lines().count() == 1
            && inputs.contains("source-one")
            && inputs.contains("source-two"),
        "agent batch was split"
    );
    ensure!(
        inputs.contains(&one.from) && inputs.contains(&two.from),
        "missing sender attribution"
    );
    drop(host_b);
    let offline: AgentMessage = ctl(
        &binary,
        &ma,
        &[
            "message",
            "send",
            "--key",
            "offline",
            &address,
            "source-one after restart",
        ],
    )?;
    assert_eq!(offline.status, agent_chat_protocol::MessageStatus::Outbox);
    let (replacement, _) = start(&db, &b.project, &b.config).await?;
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let remote: AgentMessage = ctl(&binary, &ma, &["message", "status", &offline.id])?;
        if remote.status == agent_chat_protocol::MessageStatus::Delivered {
            break;
        }
        ensure!(
            Instant::now() < deadline,
            "offline receipt did not settle: {:?}",
            remote.status
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert_eq!(
        fs::read_to_string(b.project.join("received-batches"))?
            .lines()
            .count(),
        2
    );
    // Revoke while the destination is offline, then restart both sides.
    drop(replacement);
    a.http
        .delete(a.url(&format!("messaging/peers/{}", invite.host_id)))
        .bearer_auth(&a.host.token)
        .send()
        .await?
        .error_for_status()?;
    let directory: Vec<AgentChatInfo> = ctl(&binary, &ma, &["chats", "list"])?;
    assert!(!directory.iter().any(|chat| chat.address == address));
    drop(host_a);
    let (_host_a, _) = start(&da, &origin.project, &origin.config).await?;
    let (_host_b, _) = start(&db, &b.project, &b.config).await?;
    let recipient = Client::connect(&db)?;
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let peers: Vec<LinkedHost> = recipient
            .http
            .get(recipient.url("messaging/peers"))
            .bearer_auth(&recipient.host.token)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        if peers.is_empty() {
            break;
        }
        ensure!(Instant::now() < deadline, "remote host kept a revoked link");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Ok(())
}
