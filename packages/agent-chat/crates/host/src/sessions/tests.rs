use super::*;

use agent_chat_protocol::{ChatState, CommandId, TurnStatus};
use agent_chat_providers::Choice;
use anyhow::{Context, Result};
use axum::http::StatusCode;
use tempfile::TempDir;
use tokio::time::{Duration, timeout};

#[tokio::test]
async fn terminal_event_dispatches_queued_input_once_and_control_failures_keep_the_turn_alive()
-> Result<()> {
    use agent_chat_protocol::{ControlAction, PromptPart, SessionCapabilities};
    let temp = TempDir::new()?;
    let (store, chat) = crate::tests::setup(temp.path())?;
    let sessions = Arc::new(Sessions::new(Arc::new(store), Registry::discover()));
    let (events, receiver) = mpsc::channel(16);
    let (sender, mut commands) = mpsc::channel(16);
    sessions.slot(&chat).await.lock().await.sender = Some(sender);
    let worker = Arc::clone(&sessions);
    let id = chat.clone();
    let collector = tokio::spawn(async move {
        worker
            .collect(id, String::new(), "mock".into(), receiver)
            .await
    });
    events
        .send(Event::Rich {
            event: ChatEvent::Capabilities {
                capabilities: SessionCapabilities {
                    mcp: true,
                    compact: true,
                    ..Default::default()
                },
            },
        })
        .await?;
    snapshot(&events, &sessions.db, &chat, "negotiated").await?;
    let new = |action| ChatCommand {
        id: CommandId::new(),
        action,
    };
    let compact = new(Action::Control {
        control: ControlAction::Compact,
    });
    sessions.dispatch(chat.clone(), compact.clone()).await?;
    assert!(matches!(
        commands.recv().await,
        Some(Command::Control {
            action: ControlAction::Compact,
            ..
        })
    ));
    let normal = new(Action::Send {
        text: "in flight".into(),
    });
    let bad = sessions
        .dispatch(chat.clone(), normal)
        .await
        .expect_err("compaction owns the session");
    assert_eq!(bad.status, StatusCode::CONFLICT);
    let first = new(Action::Enqueue {
        parts: vec![PromptPart::Text {
            text: "first".into(),
        }],
    });
    sessions.dispatch(chat.clone(), first.clone()).await?;
    sessions.dispatch(chat.clone(), first).await?;
    assert!(commands.try_recv().is_err());
    events
        .send(Event::ControlResult {
            id: compact.id.0,
            error: None,
        })
        .await?;
    let input = timeout(Duration::from_secs(5), commands.recv()).await?;
    assert!(
        matches!(input,Some(Command::Input{parts}) if matches!(parts.as_slice(),[agent_chat_providers::Input::Text{text}] if text=="first"))
    );
    let inspect = new(Action::Control {
        control: ControlAction::InspectMcp,
    });
    sessions.dispatch(chat.clone(), inspect.clone()).await?;
    assert!(matches!(
        commands.recv().await,
        Some(Command::Control { .. })
    ));
    events
        .send(Event::ControlResult {
            id: inspect.id.0,
            error: Some("MCP delayed".into()),
        })
        .await?;
    let state = snapshot(&events, &sessions.db, &chat, "after rejected control").await?;
    assert_eq!(state.status, TurnStatus::Running);
    assert!(state.messages.iter().any(|m| m.text == "MCP delayed"));
    let second = new(Action::Enqueue {
        parts: vec![PromptPart::Text {
            text: "second".into(),
        }],
    });
    sessions.dispatch(chat.clone(), second).await?;
    events.send(Event::Done).await?;
    let input = timeout(Duration::from_secs(5), commands.recv()).await?;
    assert!(
        matches!(input,Some(Command::Input{parts}) if matches!(parts.as_slice(),[agent_chat_providers::Input::Text{text}] if text=="second"))
    );
    events.send(Event::Done).await?;
    let final_state = snapshot(&events, &sessions.db, &chat, "queue drained").await?;
    assert!(final_state.queue.is_empty());
    assert_eq!(final_state.status, TurnStatus::Idle);
    assert!(commands.try_recv().is_err());
    drop(events);
    collector.await??;
    Ok(())
}

#[tokio::test]
async fn targeted_stop_holds_the_queue_and_never_cancels_its_successor() -> Result<()> {
    use agent_chat_protocol::PromptPart;

    let temp = TempDir::new()?;
    let (store, chat) = crate::tests::setup(temp.path())?;
    let sessions = Arc::new(Sessions::new(Arc::new(store), Registry::discover()));
    let (events, receiver) = mpsc::channel(16);
    let (sender, mut commands) = mpsc::channel(16);
    sessions.slot(&chat).await.lock().await.sender = Some(sender);
    let worker = Arc::clone(&sessions);
    let id = chat.clone();
    let collector = tokio::spawn(async move {
        worker
            .collect(id, String::new(), "mock".into(), receiver)
            .await
    });
    let command = |action| ChatCommand {
        id: CommandId::new(),
        action,
    };
    sessions
        .dispatch(
            chat.clone(),
            command(Action::Send {
                text: "first".into(),
            }),
        )
        .await?;
    assert!(matches!(commands.try_recv(), Ok(Command::Prompt { .. })));
    events
        .send(Event::Text {
            text: "partial".into(),
        })
        .await?;
    let first = snapshot(&events, &sessions.db, &chat, "started").await?;
    let turn_id = first.turn_id.context("host turn is active")?;
    sessions
        .dispatch(
            chat.clone(),
            command(Action::Enqueue {
                parts: vec![PromptPart::Text {
                    text: "later".into(),
                }],
            }),
        )
        .await?;
    let stop = command(Action::StopTurn {
        turn_id: turn_id.clone(),
    });
    let receipt = sessions.dispatch(chat.clone(), stop.clone()).await?;
    assert!(matches!(commands.try_recv(), Ok(Command::Cancel)));
    events.send(Event::Done).await?;
    let stopped = snapshot(&events, &sessions.db, &chat, "stopped").await?;
    assert!(stopped.queue_paused);
    assert_eq!(stopped.queue.len(), 1);
    assert_eq!(stopped.status, TurnStatus::Idle);
    assert!(
        stopped
            .messages
            .iter()
            .any(|message| message.text == "partial")
    );
    assert!(commands.try_recv().is_err());

    assert_eq!(sessions.dispatch(chat.clone(), stop).await?, receipt);
    sessions
        .dispatch(chat.clone(), command(Action::ResumeQueue))
        .await?;
    assert!(matches!(commands.try_recv(), Ok(Command::Input { .. })));
    let error = sessions
        .dispatch(chat.clone(), command(Action::StopTurn { turn_id }))
        .await
        .expect_err("a delayed Stop must not target the successor");
    assert_eq!(error.status, StatusCode::CONFLICT);
    let active = snapshot(&events, &sessions.db, &chat, "successor").await?;
    assert_eq!(active.status, TurnStatus::Running);
    assert!(!active.queue_paused);
    assert!(commands.try_recv().is_err());
    drop(events);
    collector.await??;
    Ok(())
}

fn question(id: &str, limit: Option<u32>) -> Event {
    Event::Request {
        kind: agent_chat_protocol::RequestKind::AnswerQuestion,
        request_id: id.into(),
        title: id.into(),
        options: vec![Choice {
            id: "skip".into(),
            label: "Skip".into(),
        }],
        accepts_text: true,
        max_reply_chars: limit,
    }
}

fn withdraw(id: &str) -> Event {
    Event::RequestWithdrawn {
        request_id: id.into(),
    }
}

fn reply(id: &str, decision_id: &DecisionId, text: &str) -> ChatCommand {
    ChatCommand {
        id: CommandId(id.into()),
        action: Action::Reply {
            decision_id: decision_id.clone(),
            text: text.into(),
        },
    }
}

// Events from a provider are ordered. Receiving this marker in replay proves the
// collector has committed all preceding requests and withdrawals.
async fn snapshot(
    events: &mpsc::Sender<Event>,
    db: &Store,
    chat: &ChatId,
    marker: &str,
) -> Result<ChatState> {
    events
        .send(Event::Tool {
            title: marker.into(),
            detail: String::new(),
        })
        .await?;
    timeout(Duration::from_secs(5), async {
        loop {
            let mut state = ChatState::default();
            for recorded in db.events(chat, 0)? {
                state.apply(&recorded.event)?;
                if matches!(recorded.event, ChatEvent::ToolActivity { ref text } if text == marker)
                {
                    return Ok(state);
                }
            }
            tokio::task::yield_now().await;
        }
    })
    .await?
}

#[tokio::test]
async fn withdrawals_advance_the_queue_and_only_one_device_can_reply() -> Result<()> {
    let temp = TempDir::new()?;
    let (store, chat) = crate::tests::setup(temp.path())?;
    let sessions = Arc::new(Sessions::new(Arc::new(store), Registry::discover()));
    let (events, receiver) = mpsc::channel(8);
    let (sender, mut commands) = mpsc::channel(8);
    let entry = sessions.slot(&chat).await;
    entry.lock().await.sender = Some(sender);
    let worker = Arc::clone(&sessions);
    let id = chat.clone();
    let collector = tokio::spawn(async move {
        worker
            .collect(id, String::new(), "mock".into(), receiver)
            .await
    });

    let prompt = ChatCommand {
        id: CommandId("send".into()),
        action: Action::Send {
            text: "Start".into(),
        },
    };
    sessions.dispatch(chat.clone(), prompt).await?;
    assert!(matches!(
        commands.recv().await,
        Some(Command::Prompt { .. })
    ));

    events.send(question("open", None)).await?;
    let first = snapshot(&events, &sessions.db, &chat, "before withdrawal").await?;
    let first = first.pending.context("missing first decision")?;
    events.send(question("queued and withdrawn", None)).await?;
    events.send(question("next", Some(2))).await?;
    events.send(withdraw("queued and withdrawn")).await?;
    events.send(withdraw("open")).await?;
    let state = snapshot(&events, &sessions.db, &chat, "after withdrawal").await?;
    let next = state.pending.context("missing second decision")?;
    assert_eq!(next.prompt, "next");
    assert_eq!(next.max_reply_chars, Some(2));
    let stale = sessions
        .dispatch(chat.clone(), reply("late", &first.id, "yes"))
        .await;
    assert_eq!(
        stale.expect_err("a withdrawn request has expired").status,
        StatusCode::CONFLICT
    );

    for invalid in ["  ", "xyz"] {
        let rejected = sessions
            .dispatch(chat.clone(), reply("invalid", &next.id, invalid))
            .await;
        assert_eq!(
            rejected
                .expect_err("the provider rejects this reply")
                .status,
            StatusCode::BAD_REQUEST
        );
    }
    let desktop = reply("desktop", &next.id, "🦀α");
    let phone = reply("phone", &next.id, "ok");
    let (one, two) = tokio::join!(
        sessions.dispatch(chat.clone(), desktop.clone()),
        sessions.dispatch(chat.clone(), phone.clone()),
    );
    let (winner, accepted, loser) = match (one, two) {
        (Ok(receipt), Err(error)) => (desktop, receipt, error),
        (Err(error), Ok(receipt)) => (phone, receipt, error),
        _ => anyhow::bail!("exactly one simultaneous reply should succeed"),
    };
    assert_eq!(loser.status, StatusCode::CONFLICT);
    assert_eq!(
        sessions.dispatch(chat.clone(), winner.clone()).await?,
        accepted
    );
    let Some(Command::Reply { request_id, text }) = commands.recv().await else {
        anyhow::bail!("the provider did not receive a written reply");
    };
    assert_eq!(request_id, "next");
    assert!(matches!(winner.action, Action::Reply { text: expected, .. } if text == expected));
    assert!(matches!(
        commands.try_recv(),
        Err(mpsc::error::TryRecvError::Empty)
    ));

    events.send(withdraw("next")).await?;
    events.send(Event::Done).await?;
    events.send(question("background", None)).await?;
    events.send(withdraw("background")).await?;
    let final_state = snapshot(&events, &sessions.db, &chat, "finished").await?;
    assert_eq!(final_state.status, TurnStatus::Idle);
    assert!(final_state.pending.is_none());
    let mut shown = Vec::new();
    let mut withdrawn = Vec::new();
    for record in sessions.db.events(&chat, 0)? {
        match record.event {
            ChatEvent::DecisionRequested { decision } => shown.push((decision.prompt, decision.id)),
            ChatEvent::DecisionWithdrawn { decision_id } => withdrawn.push(decision_id),
            _ => {}
        }
    }
    assert_eq!(
        shown
            .iter()
            .map(|(prompt, _)| prompt.as_str())
            .collect::<Vec<_>>(),
        ["open", "next", "background"]
    );
    assert_eq!(withdrawn, [first.id, shown[2].1.clone()]);
    drop(events);
    collector.await??;
    Ok(())
}
