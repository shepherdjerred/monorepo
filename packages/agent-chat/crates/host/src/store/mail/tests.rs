use super::*;
use crate::tests::setup;
use agent_chat_protocol::{ChatPatch, CommandId, SessionCapabilities};
use tempfile::TempDir;

const LOCAL: &str = "h-111111111111111111111111";
const REMOTE: &str = "h-222222222222222222222222";
fn peer(id: &str) -> LinkedHost {
    LinkedHost {
        id: id.into(),
        name: "Peer fixture".into(),
        url: "https://example.invalid".into(),
        certificate_sha256: "1".repeat(64),
    }
}
fn send(chat: &ChatId, key: &str, text: &str) -> AgentSend {
    AgentSend {
        key: key.into(),
        to: format!("{LOCAL}/{chat}"),
        text: text.into(),
        steer: false,
        expected_turn: None,
    }
}
fn submit(db: &Store, chat: &ChatId, req: &AgentSend) -> Result<AgentMessage> {
    let from = format!("{REMOTE}/a8d8d63a-43cb-417d-b35d-100000000000");
    let (s, _) = db.reserve_message(&from, req, None)?;
    Ok(db.accept_mail(chat, &s.message.id)?.0)
}
fn human(db: &Store, chat: &ChatId, key: &str, text: &str) -> Result<()> {
    db.accept(
        chat,
        &ChatCommand {
            id: CommandId(key.into()),
            action: Action::Enqueue {
                parts: vec![PromptPart::Text { text: text.into() }],
            },
        },
    )?;
    Ok(())
}
fn due(db: &Store, chat: &ChatId) -> Result<()> {
    db.write(|tx| {
        tx.execute("UPDATE mail_batches SET due=1 WHERE chat=?1", [&chat.0])?;
        Ok(())
    })?;
    Ok(())
}
#[test]
fn queue_claim_preserves_people_and_recovery_never_repeats_a_provider_write() -> Result<()> {
    let dir = TempDir::new()?;
    let (db, chat) = setup(dir.path())?;
    db.accept(
        &chat,
        &ChatCommand {
            id: CommandId("opening".into()),
            action: Action::Send {
                text: "opening".into(),
            },
        },
    )?;
    human(&db, &chat, "human-before", "first")?;
    let req = send(&chat, "one", "first agent message");
    let one = submit(&db, &chat, &req)?;
    human(&db, &chat, "human-after", "last")?;
    let two = submit(&db, &chat, &send(&chat, "two", "second agent message"))?;
    let again = submit(&db, &chat, &req)?;
    assert_eq!(one.id, again.id);
    let mut changed = req;
    changed.text.push('!');
    assert!(submit(&db, &chat, &changed).is_err());
    let queue = db.read(|tx| prompts::queue(tx, &chat))?;
    assert_eq!(queue.len(), 3);
    assert_eq!(queue[0].id, "human-before");
    assert!(queue[1].id.starts_with(BATCH));
    assert_eq!(queue[2].id, "human-after");
    db.record(&chat, &ChatEvent::TurnFinished)?;
    drop(db);
    let db = Store::open(&dir.path().join("db"))?;
    db.recover_chat(&chat)?;
    let first = db.next_queued(&chat)?.context("first human entry")?;
    assert_eq!(first[0].label(), "first");
    db.record(&chat, &ChatEvent::TurnFinished)?;
    let agent = db.next_queued(&chat)?.context("agent batch")?;
    let body: serde_json::Value = serde_json::from_str(agent[0].label())?;
    assert_eq!(body["messages"][0]["message_id"], one.id);
    assert_eq!(body["messages"][1]["message_id"], two.id);
    assert_eq!(
        db.message(&one.id)?.message.status,
        MessageStatus::Dispatching
    );
    drop(db);
    let db = Store::open(&dir.path().join("db"))?;
    db.recover_chat(&chat)?;
    assert_eq!(
        db.message(&two.id)?.message.status,
        MessageStatus::Unconfirmed
    );
    assert!(db.next_queued(&chat)?.is_none());
    assert_eq!(
        db.read(|tx| prompts::queue(tx, &chat))?[0].id,
        "human-after"
    );
    let records = db.events(&chat, 0)?;
    assert_eq!(records.iter().filter(|r| matches!(&r.event,ChatEvent::Activity{item} if item.id==format!("message:{}",one.id))).count(), 1);
    assert!(records.iter().all(|r| !matches!(&r.event,ChatEvent::PromptSubmitted{parts} if parts.iter().any(|p|p.label().contains("agent_messages")))));
    Ok(())
}

#[test]
fn idle_window_is_fixed_freezes_before_late_arrivals_and_preserves_cancelled_receipts() -> Result<()>
{
    let dir = TempDir::new()?;
    let (db, chat) = setup(dir.path())?;
    let a = submit(&db, &chat, &send(&chat, "a", "alpha"))?;
    let deadline = || {
        db.read(|tx| {
            Ok(tx.query_one(
                "SELECT due FROM mail_batches WHERE chat=?1 AND sealed=0",
                [&chat.0],
                |r| r.get::<_, i64>(0),
            )?)
        })
    };
    let first = deadline()?;
    let b = submit(&db, &chat, &send(&chat, "b", "beta"))?;
    assert_eq!(first, deadline()?);
    assert!(db.next_queued(&chat)?.is_none());
    due(&db, &chat)?;
    let late = submit(&db, &chat, &send(&chat, "c", "late"))?;
    assert_eq!(db.read(|tx| prompts::queue(tx, &chat))?.len(), 2);
    let batch = db.next_queued(&chat)?.context("sealed batch")?;
    assert!(!batch[0].label().contains("late"));
    db.record(&chat, &ChatEvent::TurnFinished)?;
    assert_eq!(db.message(&a.id)?.message.status, MessageStatus::Delivered);
    assert_eq!(db.message(&b.id)?.message.status, MessageStatus::Delivered);
    db.edit_chat(
        &chat,
        &ChatPatch {
            archived: Some(true),
            ..Default::default()
        },
    )?;
    assert_eq!(
        db.message(&late.id)?.message.status,
        MessageStatus::Rejected
    );
    assert!(!db.has_queue(&chat)?);
    Ok(())
}
#[test]
fn retry_after_lost_peer_ack_recovers_same_receipt_across_two_databases() -> Result<()> {
    let a = TempDir::new()?;
    let b = TempDir::new()?;
    let (sender, source) = setup(a.path())?;
    let (receiver, target) = setup(b.path())?;
    let from = format!("{REMOTE}/{source}");
    let request = send(&target, "retry-once", "immutable payload");
    let (outbound, _) = sender.reserve_message(&from, &request, None)?;
    let (copy, _) = receiver.reserve_message(&from, &request, Some(&outbound.message.id))?;
    receiver.accept_mail(&target, &copy.message.id)?;
    drop(sender);
    drop(receiver);
    let sender = Store::open(&a.path().join("db"))?;
    let receiver = Store::open(&b.path().join("db"))?;
    let retry = sender.deliveries(REMOTE)?;
    assert_eq!(retry.len(), 1);
    assert_eq!(retry[0].message.id, copy.message.id);
    assert!(
        !receiver
            .reserve_message(&from, &request, Some(&copy.message.id))?
            .1
    );
    assert!(!receiver.accept_mail(&target, &copy.message.id)?.1);
    due(&receiver, &target)?;
    receiver
        .next_queued(&target)?
        .context("receiver dispatch")?;
    receiver.record(&target, &ChatEvent::TurnFinished)?;
    let receipt = receiver.message(&copy.message.id)?.message;
    sender.update_mail(&copy.message.id, receipt.status, None)?;
    assert!(sender.deliveries(REMOTE)?.is_empty());
    assert_eq!(
        sender.list_mail(&from, false, 0)?[0].status,
        MessageStatus::Delivered
    );
    Ok(())
}
#[test]
fn authenticated_scope_and_live_steer_reject_stale_turns_and_bound_the_encoded_input() -> Result<()>
{
    let dir = TempDir::new()?;
    let (db, chat) = setup(dir.path())?;
    let file = db.mailbox(dir.path(), &chat)?;
    let credential: Mailbox = serde_json::from_reader(std::fs::File::open(&file)?)?;
    assert_eq!(db.agent_identity(&credential.token)?, chat);
    assert!(!db.authorized(&credential.token)?);
    assert!(db.peer_identity(&credential.token).is_err());
    assert!(db.agent_identity("bogus").is_err());
    let big = send(&chat, "escaped", &"\0".repeat(65_536));
    assert!(submit(&db, &chat, &big).is_err());
    assert!(!db.has_queue(&chat)?);
    let mut steer = send(&chat, "steer", "correction");
    steer.steer = true;
    steer.expected_turn = Some("first".into());
    assert!(submit(&db, &chat, &steer).is_err());
    db.record(
        &chat,
        &ChatEvent::Capabilities {
            capabilities: SessionCapabilities {
                steer: true,
                ..Default::default()
            },
        },
    )?;
    db.record(
        &chat,
        &ChatEvent::TurnStarted {
            turn_id: TurnId("host-turn".into()),
        },
    )?;
    db.record(
        &chat,
        &ChatEvent::ProviderTurn {
            id: "second".into(),
        },
    )?;
    assert!(submit(&db, &chat, &steer).is_err());
    steer.key = "different".into();
    steer.expected_turn = Some("second".into());
    let accepted = submit(&db, &chat, &steer)?;
    assert_eq!(accepted.status, MessageStatus::Dispatching);
    db.recover_chat(&chat)?;
    assert_eq!(
        db.message(&accepted.id)?.message.status,
        MessageStatus::Unconfirmed
    );
    assert!(db.next_queued(&chat)?.is_none());
    Ok(())
}

#[test]
fn abandoned_local_admission_and_offline_outbox_fifo_are_recoverable_while_running() -> Result<()> {
    let dir = TempDir::new()?;
    let (db, chat) = setup(dir.path())?;
    let from = format!("{LOCAL}/{chat}");
    let first = send(&chat, "first", "arrived first");
    let second = send(&chat, "second", "arrived next");
    let (a, _) = db.reserve_message(&from, &first, None)?;
    let (b, _) = db.reserve_message(&from, &second, None)?;
    assert_eq!(
        db.accept_mail(&chat, &b.message.id)?.0.status,
        MessageStatus::Outbox
    );
    let abandoned = db.local_outbox(LOCAL)?;
    assert_eq!(abandoned.len(), 2);
    for item in abandoned {
        db.accept_mail(&chat, &item.message.id)?;
    }
    assert_eq!(
        db.message(&a.message.id)?.message.status,
        MessageStatus::Queued
    );
    assert!(db.local_outbox(LOCAL)?.is_empty());
    let remote = |key: &str| AgentSend {
        to: format!("{REMOTE}/{chat}"),
        ..send(&chat, key, key)
    };
    let (early, _) = db.reserve_message(&from, &remote("early"), None)?;
    db.retry_later(&early.message.id)?;
    let (late, _) = db.reserve_message(&from, &remote("late"), None)?;
    let independent = format!("{LOCAL}/{}", random_id());
    let (other, _) = db.reserve_message(&independent, &remote("other"), None)?;
    let next = db.deliveries(LOCAL)?;
    assert_eq!(next.len(), 1);
    assert_eq!(next[0].message.id, other.message.id);
    db.update_mail(&early.message.id, MessageStatus::Queued, None)?;
    assert!(
        db.deliveries(LOCAL)?
            .iter()
            .any(|r| r.message.id == late.message.id)
    );
    Ok(())
}
#[test]
fn pin_authenticated_unlink_survives_offline_restart_and_an_old_grant_cannot_unlink_a_new_one()
-> Result<()> {
    let dir = TempDir::new()?;
    let (db, chat) = setup(dir.path())?;
    let remote = peer(REMOTE);
    let invite = random_id();
    db.invite(&invite)?;
    let old = db.enroll(&invite, &remote, "outgoing")?;
    assert!(db.check_invite(&invite, &remote, "changed").is_err());
    assert_eq!(db.enroll(&invite, &remote, "outgoing")?, old);
    let outgoing = db.peer(REMOTE)?;
    let mut request = send(&chat, "unattempted", "content");
    request.to = format!("{REMOTE}/{chat}");
    let from = format!("{LOCAL}/{chat}");
    let (a, _) = db.reserve_message(&from, &request, None)?;
    request.key = "attempted".into();
    let (b, _) = db.reserve_message(&from, &request, None)?;
    db.attempt(&outgoing, &b.message.id)?;
    db.unlink(REMOTE)?;
    assert_eq!(
        db.message(&a.message.id)?.message.status,
        MessageStatus::Rejected
    );
    assert_eq!(
        db.message(&b.message.id)?.message.status,
        MessageStatus::Unconfirmed
    );
    assert!(db.peer_identity(&old).is_err());
    drop(db);
    let db = Store::open(&dir.path().join("db"))?;
    let revoked = db.revocations()?;
    assert_eq!(revoked.len(), 1);
    let pending = db.pending_link(REMOTE, "new request")?;
    db.complete_link(&remote, &pending, "fresh outgoing")?;
    assert!(db.peer_unlink(&old).is_err());
    assert_eq!(db.peer_identity(&pending)?, REMOTE);
    db.revoke_result(&revoked[0].token, true)?;
    assert!(db.revocations()?.is_empty());
    Ok(())
}
#[test]
fn interrupted_remote_steer_only_polls_and_a_late_local_ack_settles_uncertain_delivery()
-> Result<()> {
    let dir = TempDir::new()?;
    let (db, chat) = setup(dir.path())?;
    let remote = peer(REMOTE);
    let inbound = db.pending_link(REMOTE, "new link")?;
    db.complete_link(&remote, &inbound, "outgoing")?;
    let origin = format!("{LOCAL}/{chat}");
    let mut s = send(&chat, "steering", "precise correction");
    s.steer = true;
    s.expected_turn = Some("active".into());
    s.to = format!("{REMOTE}/{chat}");
    let (sent, _) = db.reserve_message(&origin, &s, None)?;
    db.update_mail(&sent.message.id, MessageStatus::Dispatching, None)?;
    db.interrupted_submissions(LOCAL)?;
    assert_eq!(
        db.message(&sent.message.id)?.message.status,
        MessageStatus::Unconfirmed
    );
    db.write(|tx| {
        tx.execute("UPDATE mail_messages SET retry_at=0", [])?;
        Ok(())
    })?;
    let poll = db.deliveries(LOCAL)?;
    assert_eq!(poll.len(), 1);
    assert_eq!(poll[0].message.status, MessageStatus::Unconfirmed);
    s.key = "inbound".into();
    s.to = origin;
    db.record(
        &chat,
        &ChatEvent::TurnStarted {
            turn_id: TurnId("local".into()),
        },
    )?;
    db.record(
        &chat,
        &ChatEvent::ProviderTurn {
            id: "active".into(),
        },
    )?;
    db.record(
        &chat,
        &ChatEvent::Capabilities {
            capabilities: SessionCapabilities {
                steer: true,
                ..Default::default()
            },
        },
    )?;
    let local = submit(&db, &chat, &s)?;
    let native_id = format!("{STEER}{}", local.id);
    db.accept(
        &chat,
        &ChatCommand {
            id: CommandId(native_id.clone()),
            action: Action::Steer {
                turn_id: "active".into(),
                parts: input(std::slice::from_ref(&local))?,
            },
        },
    )?;
    db.update_mail(
        &local.id,
        MessageStatus::Unconfirmed,
        Some("IPC receipt lost"),
    )?;
    db.finish_operation(&chat, &native_id, None)?;
    assert_eq!(
        db.message(&local.id)?.message.status,
        MessageStatus::Delivered
    );
    Ok(())
}
