use std::{
    fs,
    path::Path,
    process::Command,
    sync::{Arc, Barrier},
};

use agent_chat_protocol::{
    Action, ChatCommand, ChatEvent, ChatId, ChatState, CommandId, CreateChat, DecisionId,
    DecisionOption, PendingDecision, TurnStatus, WorkspaceMode,
};
use anyhow::{Context, Result, ensure};
use axum::http::StatusCode;
use tempfile::TempDir;

use crate::{
    identity::{Pairing, StateDir},
    store::Store,
    workspace,
};

#[test]
fn v3_history_migrates_streamed_words_and_pages_stably_after_an_insert() -> Result<()> {
    use crate::store::HistoryFilters;
    let dir = TempDir::new()?;
    let path = dir.path().join("v3.sqlite");
    let old = rusqlite::Connection::open(&path)?;
    old.execute_batch(include_str!("schema.sql"))?;
    old.execute_batch(r#"
        CREATE TABLE capabilities(provider TEXT PRIMARY KEY,models TEXT NOT NULL,modes TEXT NOT NULL);
        ALTER TABLE chats RENAME COLUMN options TO pending_decision;
        INSERT INTO projects(id,name,path) VALUES('p','Project','/project');
        INSERT INTO chats (id,creation_id,request,project,provider,title,status,ready)
        VALUES ('older','1','{}','p','fake','Older','{"kind":"idle"}',1),
               ('newer','2','{}','p','fake','Newer','{"kind":"idle"}',1);
        INSERT INTO events(chat,seq,body) VALUES
             ('older',1,'{"type":"assistant_delta","text":"inter"}'),
             ('older',2,'{"type":"assistant_delta","text":"rupted word"}'),
             ('older',3,'{"type":"turn_finished"}'),
             ('older',4,'{"type":"assistant_delta","text":"different answer"}'),
             ('older',5,'{"type":"turn_finished"}');
        PRAGMA user_version=3;
    "#)?;
    drop(old);
    let db = Store::open(&path)?;
    let q = |value| serde_json::from_value::<HistoryFilters>(value);
    let found = db.history("phone", &q(serde_json::json!({"q":"interrupted word"}))?)?;
    assert_eq!(found[0].sequence, 1);
    assert!(found[0].snippet.contains("interrupted word"));
    assert!(!found[0].snippet.contains("different"));
    let first = db
        .history("phone", &q(serde_json::json!({"limit":1}))?)?
        .remove(0);
    let newer = request(db.register_project(dir.path())?.id);
    let (new_id, _) = db.reserve_chat(&newer, true)?;
    db.finish_chat(&new_id, dir.path())?;
    db.edit_chat(
        &new_id,
        &agent_chat_protocol::ChatPatch {
            pinned: Some(true),
            ..Default::default()
        },
    )?;
    let tail=db.history("phone",&q(serde_json::json!({"before_pinned":first.pinned,"before_updated":first.updated_at,"before_id":first.chat.id.0}))?)?;
    assert_eq!(tail.len(), 1);
    assert_ne!(tail[0].chat.id, first.chat.id);
    assert_ne!(tail[0].chat.id, new_id);
    Ok(())
}

#[test]
fn queue_claim_is_atomic_and_uncertain_delivery_is_never_replayed() -> Result<()> {
    use agent_chat_protocol::PromptPart;
    let dir = TempDir::new()?;
    let (db, id) = setup(dir.path())?;
    let first = prompt("start", "original");
    db.accept(&id, &first)?;
    let parts = vec![PromptPart::Text {
        text: "queued".into(),
    }];
    let command = ChatCommand {
        id: CommandId("q".into()),
        action: Action::Enqueue {
            parts: parts.clone(),
        },
    };
    db.accept(&id, &command)?;
    assert!(db.next_queued(&id)?.is_none());
    db.record(&id, &ChatEvent::TurnFinished)?;
    drop(db);
    let db = Store::open(&dir.path().join("db"))?;
    db.recover()?;
    assert_eq!(db.queued_idle()?.as_slice(), std::slice::from_ref(&id));
    assert_eq!(db.next_queued(&id)?, Some(parts));
    drop(db);
    let db = Store::open(&dir.path().join("db"))?;
    db.recover()?;
    assert!(db.queued_idle()?.is_empty());
    assert!(!db.accept(&id, &command)?.1);
    assert!(matches!(
        db.chat(&id)?.status,
        TurnStatus::Unconfirmed { .. }
    ));
    Ok(())
}

#[test]
fn an_old_v4_reader_cannot_dispatch_or_replace_held_followups() -> Result<()> {
    use agent_chat_protocol::PromptPart;

    let dir = TempDir::new()?;
    let (db, chat) = setup(dir.path())?;
    db.accept(&chat, &prompt("first", "in flight"))?;
    let turn_id = db
        .events(&chat, 0)?
        .into_iter()
        .find_map(|item| match item.event {
            ChatEvent::TurnStarted { turn_id } => Some(turn_id),
            _ => None,
        })
        .context("host turn is active")?;
    let parts = vec![PromptPart::Text {
        text: "hold this".into(),
    }];
    let command = |action| ChatCommand {
        id: CommandId::new(),
        action,
    };
    let queued = command(Action::Enqueue {
        parts: parts.clone(),
    });
    db.accept(&chat, &queued)?;
    db.accept(&chat, &command(Action::StopTurn { turn_id }))?;
    db.record(&chat, &ChatEvent::TurnFinished)?;
    drop(db);

    let path = dir.path().join("db");
    let legacy = rusqlite::Connection::open(&path)?;
    let version: u32 = legacy.query_one("PRAGMA user_version", [], |row| row.get(0))?;
    assert_eq!(version, 4);
    let visible: String =
        legacy.query_row("SELECT queue FROM chats WHERE id=?1", [&chat.0], |row| {
            row.get(0)
        })?;
    assert_eq!(visible, "[]");
    let overwrite = legacy.execute("UPDATE chats SET queue='[{}]' WHERE id=?1", [&chat.0]);
    assert!(
        overwrite
            .expect_err("the legacy write must fail without releasing the hold")
            .to_string()
            .contains("paused queue")
    );
    drop(legacy);

    let db = Store::open(&path)?;
    db.recover()?;
    assert!(!db.has_queue(&chat)?);
    assert!(db.next_queued(&chat)?.is_none());
    let edited = vec![PromptPart::Text {
        text: "edited while held".into(),
    }];
    db.accept(
        &chat,
        &command(Action::EditQueued {
            id: queued.id.0,
            parts: edited.clone(),
        }),
    )?;
    assert!(db.next_queued(&chat)?.is_none());
    db.accept(&chat, &command(Action::ResumeQueue))?;
    assert_eq!(db.next_queued(&chat)?, Some(edited));
    Ok(())
}

#[test]
fn resource_and_attachment_metadata_are_confined_to_the_chat() -> Result<()> {
    use agent_chat_protocol::{Draft, PromptPart};
    let dir = TempDir::new()?;
    let project = dir.path().join("project");
    fs::create_dir(&project)?;
    let (db, chat) = setup(&project)?;
    fs::write(dir.path().join("external"), "external")?;
    fs::write(project.join("local"), "local")?;
    let draft = |path: &str| Draft {
        text: "".into(),
        parts: vec![PromptPart::Resource { path: path.into() }],
    };
    assert!(db.set_draft(&chat, &draft("../external")).is_err());
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(dir.path().join("external"), project.join("escape"))?;
        assert!(db.set_draft(&chat, &draft("escape")).is_err());
    }
    db.set_draft(&chat, &draft("local"))?;
    let mut file = db.upload(&chat, "a.txt", "text/plain", b"hello")?;
    file.name = "forged.txt".into();
    assert!(
        db.set_draft(
            &chat,
            &Draft {
                text: String::new(),
                parts: vec![PromptPart::Attachment { file }]
            }
        )
        .is_err()
    );
    assert!(
        db.upload(&chat, "a.png", "image/png", b"not-an-image")
            .is_err()
    );
    Ok(())
}

#[test]
fn incremental_search_keeps_projection_sequences_and_replaces_activity_snapshots() -> Result<()> {
    use agent_chat_protocol::{ActivityItem, SessionCapabilities};
    let dir = TempDir::new()?;
    let (db, chat) = setup(dir.path())?;
    let mut item = ActivityItem {
        id: "task".into(),
        title: "Actual task".into(),
        body: "outdated summary".into(),
        status: "running".into(),
        ..Default::default()
    };
    db.record(&chat, &ChatEvent::Activity { item: item.clone() })?;
    db.record(
        &chat,
        &ChatEvent::AssistantDelta {
            text: "split".into(),
        },
    )?;
    db.record(
        &chat,
        &ChatEvent::Capabilities {
            capabilities: SessionCapabilities::default(),
        },
    )?;
    item.body = "middle summary".into();
    db.record(&chat, &ChatEvent::Activity { item: item.clone() })?;
    db.record(
        &chat,
        &ChatEvent::Context {
            used: 23,
            capacity: None,
        },
    )?;
    db.record(
        &chat,
        &ChatEvent::AssistantDelta {
            text: "word".into(),
        },
    )?;
    item.status = "completed".into();
    item.body = "penultimate snapshot".into();
    db.record(&chat, &ChatEvent::Activity { item: item.clone() })?;
    item.body = "final snapshot".into();
    db.record(&chat, &ChatEvent::Activity { item })?;
    db.record(&chat, &ChatEvent::TurnFinished)?;
    let query = |q: &str| -> Result<Vec<agent_chat_protocol::HistoryEntry>> {
        Ok(db.history(
            "phone",
            &serde_json::from_value(serde_json::json!({"q":q}))?,
        )?)
    };
    assert_eq!(query("splitword")?[0].sequence, 2);
    assert_eq!(query("final snapshot")?[0].sequence, 1);
    assert!(query("penultimate")?.is_empty());
    assert!(query("outdated")?.is_empty());
    Ok(())
}

fn request(project_id: String) -> CreateChat {
    CreateChat {
        command_id: CommandId("create".into()),
        project_id,
        provider_id: "fake".into(),
        title: "My chat".into(),
        workspace: WorkspaceMode::Existing,
        model: None,
        mode: None,
    }
}

pub(super) fn setup(dir: &Path) -> Result<(Store, ChatId)> {
    let db = Store::open(&dir.join("db"))?;
    let project = db.register_project(dir)?;
    let (id, ready) = db.reserve_chat(&request(project.id), true)?;
    assert!(!ready);
    db.finish_chat(&id, dir)?;
    Ok((db, id))
}

fn prompt(id: &str, text: &str) -> ChatCommand {
    ChatCommand {
        id: CommandId(id.into()),
        action: Action::Send { text: text.into() },
    }
}

#[test]
fn independent_connections_serialize_a_command_and_recover_only_the_lost_chat() -> Result<()> {
    let dir = TempDir::new()?;
    let (db, first) = setup(dir.path())?;
    let mut create = request(db.projects()?[0].id.clone());
    create.command_id = CommandId("second".into());
    let (second, _) = db.reserve_chat(&create, true)?;
    db.finish_chat(&second, dir.path())?;
    db.accept(&second, &prompt("second-message", "keep working"))?;
    let connections: Vec<_> = (0..4)
        .map(|_| Store::open(&dir.path().join("db")))
        .collect::<Result<_>>()?;
    let gate = Arc::new(Barrier::new(connections.len()));
    let mut calls = Vec::new();
    for connection in connections {
        let chat = first.clone();
        let gate = gate.clone();
        calls.push(std::thread::spawn(move || {
            gate.wait();
            connection.accept(&chat, &prompt("same-id", "one prompt"))
        }));
    }
    let mut accepted = 0;
    for call in calls {
        if call.join().expect("SQLite writer")?.1 {
            accepted += 1;
        }
    }
    assert_eq!(accepted, 1);
    db.recover_chat(&first)?;
    db.recover_chat(&first)?;
    assert_eq!(db.events(&first, 0)?.len(), 3);
    assert_eq!(db.chat(&second)?.status, TurnStatus::Running);
    assert_eq!(db.events(&second, 0)?.len(), 2);
    Ok(())
}

#[test]
fn concurrent_first_open_finishes_a_single_migration() -> Result<()> {
    let dir = TempDir::new()?;
    let path = dir.path().join("db");
    let gate = Arc::new(Barrier::new(4));
    let mut openers = vec![];
    for _ in 0..4 {
        let path = path.clone();
        let gate = gate.clone();
        openers.push(std::thread::spawn(move || {
            gate.wait();
            Store::open(&path)
        }));
    }
    for opener in openers {
        assert!(
            opener
                .join()
                .expect("migration client")?
                .chats()?
                .is_empty()
        );
    }
    let schema: u32 =
        rusqlite::Connection::open(path)?.query_one("PRAGMA user_version", [], |r| r.get(0))?;
    assert_eq!(schema, 4);
    Ok(())
}

#[cfg(any(target_os = "macos", windows))]
#[test]
fn upgrade_requires_native_resume_and_no_unfinished_background_work() -> Result<()> {
    use agent_chat_protocol::{ActivityItem, ActivityKind, SessionCapabilities};
    let dir = TempDir::new()?;
    let (db, chat) = setup(dir.path())?;
    db.set_resume(&chat, "native-session")?;
    assert!(!db.can_retire(&chat)?);
    db.record(
        &chat,
        &ChatEvent::Capabilities {
            capabilities: SessionCapabilities {
                resumable: true,
                ..Default::default()
            },
        },
    )?;
    assert!(db.can_retire(&chat)?);
    let mut tool = ActivityItem {
        id: "test-tool".into(),
        kind: ActivityKind::Tool,
        status: "inProgress".into(),
        ..Default::default()
    };
    db.record(&chat, &ChatEvent::Activity { item: tool.clone() })?;
    assert!(!db.can_retire(&chat)?);
    tool.status = "completed".into();
    db.record(&chat, &ChatEvent::Activity { item: tool })?;
    assert!(db.can_retire(&chat)?);
    Ok(())
}

#[cfg(any(target_os = "macos", windows))]
#[test]
fn loss_of_background_worker_revokes_only_its_live_actions() -> Result<()> {
    use agent_chat_protocol::{ActivityItem, ActivityKind};
    let dir = TempDir::new()?;
    let (db, lost) = setup(dir.path())?;
    let mut neighbor = request(db.projects()?[0].id.clone());
    neighbor.command_id = CommandId("neighbor".into());
    let (neighbor, _) = db.reserve_chat(&neighbor, true)?;
    db.finish_chat(&neighbor, dir.path())?;
    let activity = ChatEvent::Activity {
        item: ActivityItem {
            id: "bg".into(),
            kind: ActivityKind::Command,
            status: "running".into(),
            body: "retained output".into(),
            actions: vec!["stop".into()],
            ..Default::default()
        },
    };
    db.record(&lost, &activity)?;
    db.record(&neighbor, &activity)?;
    assert_eq!(db.chat(&lost)?.status, TurnStatus::Idle);
    assert_eq!(db.busy_chats()?.len(), 2);
    db.recover_chat(&lost)?;
    db.recover_chat(&lost)?;
    let records = db.events(&lost, 0)?;
    assert_eq!(records.len(), 3);
    assert!(
        matches!(&records[1].event,ChatEvent::Activity{item} if item.status=="unconfirmed" && item.actions.is_empty() && item.body=="retained output")
    );
    assert!(matches!(
        db.chat(&lost)?.status,
        TurnStatus::Unconfirmed { .. }
    ));
    assert_eq!(db.busy_chats()?, vec![neighbor.clone()]);
    assert_eq!(db.events(&neighbor, 0)?[0].event, activity);
    Ok(())
}

#[test]
fn simultaneous_retries_commit_one_message_and_survive_restart() -> Result<()> {
    let dir = TempDir::new()?;
    let (db, id) = setup(dir.path())?;
    let db = Arc::new(db);
    let count = 6;
    let barrier = Arc::new(Barrier::new(count));
    let mut workers = Vec::new();
    for _ in 0..count {
        let barrier = Arc::clone(&barrier);
        let db = Arc::clone(&db);
        let id = id.clone();
        workers.push(std::thread::spawn(move || {
            barrier.wait();
            db.accept(&id, &prompt("one", "hello"))
        }));
    }
    let mut dispatched = 0;
    for worker in workers {
        let (receipt, fresh) = worker
            .join()
            .map_err(|_| anyhow::anyhow!("worker panicked"))??;
        assert_eq!(receipt.sequence, 2);
        if fresh {
            dispatched += 1;
        }
    }
    assert_eq!(dispatched, 1);
    assert_eq!(db.events(&id, 0)?.len(), 2);
    assert_eq!(
        db.accept(&id, &prompt("one", "different"))
            .expect_err("reject colliding command")
            .status,
        StatusCode::CONFLICT
    );
    drop(db);
    let db = Store::open(&dir.path().join("db"))?;
    db.recover()?;
    assert!(matches!(
        db.chat(&id)?.status,
        TurnStatus::Unconfirmed { .. }
    ));
    assert!(!db.accept(&id, &prompt("one", "hello"))?.1);
    db.recover()?;
    assert_eq!(db.events(&id, 2)?.len(), 1);
    Ok(())
}

#[test]
fn replay_resumes_at_the_advertised_page_boundary() -> Result<()> {
    use agent_chat_protocol::EVENT_PAGE_SIZE;

    let dir = TempDir::new()?;
    let (db, id) = setup(dir.path())?;
    let event = ChatEvent::AssistantDelta { text: "x".into() };
    for _ in 0..=EVENT_PAGE_SIZE {
        db.record(&id, &event)?;
    }
    let first = db.events(&id, 0)?;
    assert_eq!(first.len(), EVENT_PAGE_SIZE);
    let last = first.last().context("missing first replay page")?.sequence;
    let second = db.events(&id, last)?;
    assert_eq!(second.len(), 1);
    assert_eq!(second[0].sequence, last + 1);
    assert!(db.events(&id, second[0].sequence)?.is_empty());
    Ok(())
}

#[test]
fn recovery_requires_the_current_failure_and_replays_without_a_fork_checkpoint() -> Result<()> {
    let dir = TempDir::new()?;
    let (db, chat) = setup(dir.path())?;
    db.accept(&chat, &prompt("original", "hello"))?;
    db.record(
        &chat,
        &ChatEvent::DeliveryUnconfirmed {
            reason: "No reply from worker".into(),
        },
    )?;
    let sequence = db
        .events(&chat, 0)?
        .last()
        .context("missing event")?
        .sequence;
    let rows = db.agent_directory("test-host")?;
    assert_eq!(rows[0].state, agent_chat_protocol::WorkState::NeedsRecovery);
    assert_eq!(rows[0].reason, "No reply from worker");
    assert!(db.accept(&chat, &prompt("another", "again")).is_err());
    assert!(db.acknowledge_recovery(&chat, sequence - 1).is_err());
    db.acknowledge_recovery(&chat, sequence)?;
    db.acknowledge_recovery(&chat, sequence)?;
    assert_eq!(db.events(&chat, sequence)?.len(), 1);
    let mut replay = ChatState::default();
    for row in db.events(&chat, 0)? {
        replay.apply(&row.event)?;
    }
    assert!(replay.checkpoints.is_empty());
    assert_eq!(replay.status, db.chat(&chat)?.status);
    assert_eq!(replay.work_state(), agent_chat_protocol::WorkState::Ready);
    assert!(db.attention()?.is_empty());
    db.accept(&chat, &prompt("another", "fresh input"))?;
    Ok(())
}

#[test]
fn codex_keeps_only_the_last_confirmed_permission_policy_for_resume() -> Result<()> {
    use agent_chat_protocol::ControlAction;
    let dir = TempDir::new()?;
    let (db, chat) = setup(dir.path())?;
    let sql = rusqlite::Connection::open(dir.path().join("db"))?;
    sql.execute("UPDATE chats SET provider='codex' WHERE id=?1", [&chat.0])?;
    for (id, value, error) in [
        ("permissions", "workspace", None),
        ("sandboxPolicy", "read-only", Some("refused")),
        ("sandboxPolicy", "workspace-write", None),
        ("permissions", "workspace", None),
    ] {
        let action = Action::Control {
            control: ControlAction::SetOption {
                id: id.into(),
                value: value.into(),
            },
        };
        sql.execute(
            "INSERT INTO operations(chat,id,action) VALUES(?1,'operation',?2)",
            rusqlite::params![chat.0, serde_json::to_string(&action)?],
        )?;
        db.finish_operation(&chat, "operation", error)?;
        let (expected_id, expected_value) = if error.is_some() {
            ("permissions", "workspace")
        } else {
            (id, value)
        };
        assert_eq!(
            db.selections(&chat)?,
            vec![(expected_id.into(), expected_value.into())]
        );
    }
    Ok(())
}

#[test]
fn decisions_reject_stale_choices_and_replay_to_same_state() -> Result<()> {
    let dir = TempDir::new()?;
    let (db, id) = setup(dir.path())?;
    db.accept(&id, &prompt("one", "test"))?;
    let decision_id = DecisionId("decision".into());
    db.record(
        &id,
        &ChatEvent::DecisionRequested {
            decision: PendingDecision {
                kind: agent_chat_protocol::RequestKind::ApproveAction,
                id: decision_id.clone(),
                prompt: "Open file?".into(),
                accepts_text: false,
                max_reply_chars: None,
                options: vec![DecisionOption {
                    id: "yes".into(),
                    label: "Allow".into(),
                }],
            },
        },
    )?;
    let answer = |id: &str, option: &str| ChatCommand {
        id: CommandId(id.into()),
        action: Action::Answer {
            decision_id: decision_id.clone(),
            option_id: option.into(),
        },
    };
    assert_eq!(
        db.accept(&id, &answer("bad", "invalid"))
            .expect_err("invalid option")
            .status,
        StatusCode::BAD_REQUEST
    );
    assert!(db.accept(&id, &answer("answer", "yes"))?.1);
    let reader = rusqlite::Connection::open(dir.path().join("db"))?;
    let pending: Option<String> = reader.query_row(
        "SELECT pending_decision FROM chats WHERE id = ?1",
        [&id.0],
        |row| row.get(0),
    )?;
    assert!(
        pending.is_none(),
        "answered approval must also clear the stored request"
    );
    assert!(!db.accept(&id, &answer("answer", "yes"))?.1);
    assert_eq!(
        db.accept(&id, &answer("late", "yes"))
            .expect_err("expired decision")
            .status,
        StatusCode::CONFLICT
    );
    db.record(&id, &ChatEvent::AssistantDelta { text: "Yes".into() })?;
    db.record(&id, &ChatEvent::TurnFinished)?;
    let mut state = ChatState::default();
    for event in db.events(&id, 0)? {
        state.apply(&event.event)?;
    }
    assert_eq!(state.status, db.chat(&id)?.status);
    assert_eq!(state.status, TurnStatus::Idle);
    Ok(())
}

#[test]
fn migration_keeps_older_permission_prompts_choice_only() -> Result<()> {
    let dir = TempDir::new()?;
    let path = dir.path().join("db");
    let conn = rusqlite::Connection::open(&path)?;
    conn.execute_batch(include_str!("schema.sql"))?;
    // Schema 1 stored options in the summary and the full request in the log.
    conn.execute_batch(r#"
        INSERT INTO projects (id, name, path) VALUES ('project', 'Project', '/fixture');
        INSERT INTO chats (id, creation_id, request, project, provider, title, status, ready, options)
        VALUES ('chat', 'create', '{}', 'project', 'fake', 'Legacy',
                '{"kind":"waiting","decision_id":"request"}', 1, '[{"id":"no","label":"Deny"}]');
        INSERT INTO events (chat, seq, body) VALUES ('chat', 1,
            '{"type":"decision_requested","decision":{"id":"request","prompt":"Edit?","options":[{"id":"no","label":"Deny"}]}}');
    "#)?;
    drop(conn);
    let db = Store::open(&path)?;
    let chat = ChatId("chat".into());
    let decision_id = DecisionId("request".into());
    let reply = ChatCommand {
        id: CommandId("response".into()),
        action: Action::Reply {
            decision_id: decision_id.clone(),
            text: "custom".into(),
        },
    };
    assert_eq!(
        db.accept(&chat, &reply)
            .expect_err("legacy permissions require an option")
            .status,
        StatusCode::BAD_REQUEST
    );
    let choice = ChatCommand {
        id: reply.id,
        action: Action::Answer {
            decision_id,
            option_id: "no".into(),
        },
    };
    assert!(db.accept(&chat, &choice)?.1);
    Ok(())
}

#[test]
fn incomplete_creation_reserves_its_directory_and_rejects_changed_content() -> Result<()> {
    let dir = TempDir::new()?;
    let db = Store::open(&dir.path().join("db"))?;
    let mut create = request(db.register_project(dir.path())?.id);
    let (id, _) = db.reserve_chat(&create, true)?;
    assert!(db.chats()?.is_empty());
    drop(db);
    let db = Store::open(&dir.path().join("db"))?;
    assert_eq!(db.reserve_chat(&create, false)?, (id.clone(), false));
    db.finish_chat(&id, dir.path())?;
    assert_eq!(db.reserve_chat(&create, false)?, (id, true));
    create.title = "other".into();
    assert_eq!(
        db.reserve_chat(&create, false)
            .expect_err("creation IDs are immutable")
            .status,
        StatusCode::CONFLICT
    );
    Ok(())
}

#[test]
fn private_identity_and_single_use_pair_code() -> Result<()> {
    let temp = TempDir::new()?;
    let directory = temp.path().join("host");
    let holder = StateDir::acquire(&directory)?;
    assert!(StateDir::acquire(&directory).is_err());
    let mut pairing = Pairing::new(&holder.path, "test fingerprint".into());
    let first = pairing.issue(9999)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(holder.path.join("pairing.json"))?
                .permissions()
                .mode()
                & 0o077,
            0
        );
    }
    assert!(!pairing.consume("bad")?);
    let second = pairing.issue(9999)?;
    assert!(!pairing.consume(&first.code)?);
    assert!(pairing.consume(&second.code)?);
    assert!(!pairing.consume(&second.code)?);
    assert!(!holder.path.join("pairing.json").exists());
    Ok(())
}

#[cfg(windows)]
#[test]
fn refuses_existing_state_directory_readable_by_everyone() -> Result<()> {
    let temp = TempDir::new()?;
    let dir = temp.path().join("deliberately-public-empty-fixture");
    fs::create_dir(&dir)?;
    let output = Command::new("icacls.exe")
        .arg(&dir)
        .args(["/grant", "*S-1-1-0:(RX)"])
        .output()?;
    ensure!(output.status.success(), "preparing ACL fixture failed");
    assert!(StateDir::acquire(&dir).is_err());
    assert!(!dir.join("host.lock").exists());
    Ok(())
}

#[cfg(windows)]
#[test]
fn refuses_junctions_even_when_the_target_is_private() -> Result<()> {
    let temp = TempDir::new()?;
    let target = temp.path().join("target");
    drop(StateDir::acquire(&target)?);
    let junction = temp.path().join("junction");
    // mklink /J works without the symbolic-link privilege. Its two arguments
    // are literal fixture names, independent of the path to the temp directory.
    let output = Command::new("cmd.exe")
        .current_dir(temp.path())
        .args(["/d", "/c", "mklink", "/J", "junction", "target"])
        .output()?;
    ensure!(
        output.status.success(),
        "preparing Windows junction fixture failed"
    );
    let result = StateDir::acquire(&junction);
    fs::remove_dir(&junction)?;
    assert!(result.is_err());
    Ok(())
}

#[test]
fn provisioned_worktree_isolated_and_reusable() -> Result<()> {
    let dir = TempDir::new()?;
    let repo = dir.path().join("project");
    fs::create_dir(&repo)?;
    fn git(project: &Path, args: &[&str]) -> Result<()> {
        let status = Command::new("git")
            .current_dir(project)
            .args(args)
            .output()?;
        ensure!(
            status.status.success(),
            "git failed: {}",
            String::from_utf8_lossy(&status.stderr)
        );
        Ok(())
    }
    git(&repo, &["init", "--quiet"])?;
    fs::write(repo.join("input"), "initial")?;
    git(&repo, &["add", "input"])?;
    git(
        &repo,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "commit.gpgSign=false",
            "commit",
            "-qm",
            "fixture",
        ],
    )?;
    fs::write(repo.join("input"), "work in progress")?;
    let checkout = dir.path().join("worktrees/chat");
    let project = workspace::project_root(&repo)?;
    assert_eq!(
        workspace::provision(&project, &checkout, &WorkspaceMode::Worktree)?,
        checkout
    );
    assert_eq!(
        workspace::provision(&project, &checkout, &WorkspaceMode::Worktree)?,
        checkout
    );
    assert_eq!(fs::read_to_string(checkout.join("input"))?, "initial");
    assert_eq!(fs::read_to_string(repo.join("input"))?, "work in progress");
    assert_eq!(
        workspace::provision(&project, &checkout, &WorkspaceMode::Existing)?,
        project
    );
    let arbitrary = checkout
        .parent()
        .context("missing parent")?
        .join("unrelated");
    fs::create_dir(&arbitrary)?;
    assert!(workspace::provision(&project, &arbitrary, &WorkspaceMode::Worktree).is_err());
    Ok(())
}
