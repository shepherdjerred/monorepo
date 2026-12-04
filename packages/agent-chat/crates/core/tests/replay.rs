use agent_chat_core::{
    ChatEvent, ChatState, DecisionId, DecisionOption, PendingDecision, Role, StateError, TurnId,
    TurnStatus,
};

fn question() -> PendingDecision {
    PendingDecision {
        kind: Default::default(),
        id: DecisionId("request-1".into()),
        prompt: "Apply the edit?".into(),
        accepts_text: false,
        max_reply_chars: None,
        options: vec![DecisionOption {
            id: "deny-once".into(),
            label: "Decline".into(),
        }],
    }
}

#[test]
fn foreground_waits_and_live_background_work_have_independent_lifetimes() -> Result<(), StateError>
{
    use agent_chat_core::{ActivityItem, WorkKind, WorkState};
    let mut chat = ChatState::default();
    let mut background = ActivityItem {
        id: "bg".into(),
        work: Some(WorkKind::BackgroundCommand),
        status: "background".into(),
        ..Default::default()
    };
    let mut dependency = ActivityItem {
        id: "child".into(),
        work: Some(WorkKind::Child),
        status: "inProgress".into(),
        ..Default::default()
    };
    chat.apply(&ChatEvent::Activity {
        item: background.clone(),
    })?;
    assert_eq!(
        (chat.work_state(), chat.active_commands()),
        (WorkState::Ready, 1)
    );
    chat.apply(&ChatEvent::TurnStarted {
        turn_id: TurnId("a".into()),
    })?;
    chat.apply(&ChatEvent::Activity {
        item: dependency.clone(),
    })?;
    assert_eq!(chat.work_state(), WorkState::Working);
    dependency.waiting_on_work = true;
    chat.apply(&ChatEvent::Activity {
        item: dependency.clone(),
    })?;
    assert_eq!(chat.work_state(), WorkState::WaitingOnWork);
    chat.apply(&ChatEvent::DecisionRequested {
        decision: question(),
    })?;
    assert_eq!(chat.work_state(), WorkState::WaitingForYou);
    chat.apply(&ChatEvent::DecisionWithdrawn {
        decision_id: question().id,
    })?;
    assert_eq!(chat.work_state(), WorkState::WaitingOnWork);
    chat.apply(&ChatEvent::TurnFinished)?;
    assert_eq!(
        (chat.work_state(), chat.active_children()),
        (WorkState::Ready, 1)
    );
    chat.apply(&ChatEvent::TurnStarted {
        turn_id: TurnId("b".into()),
    })?;
    assert_eq!(chat.work_state(), WorkState::Working);
    background.status = "no longer listed".into();
    chat.apply(&ChatEvent::Activity { item: background })?;
    assert_eq!(chat.active_commands(), 0);
    chat.apply(&ChatEvent::Interrupted {
        reason: "provider failed".into(),
    })?;
    assert_eq!(chat.work_state(), WorkState::NeedsRecovery);
    Ok(())
}

#[test]
fn cumulative_turn_patches_replace_snapshots_even_when_the_last_diff_is_empty()
-> Result<(), StateError> {
    use agent_chat_core::ActivityItem;
    let mut state = ChatState::default();
    for (turn, diff) in [
        ("a", "first"),
        ("b", "independent"),
        ("a", "updated"),
        ("a", ""),
    ] {
        state.apply(&ChatEvent::Activity {
            item: ActivityItem {
                id: format!("diff:{turn}"),
                turn_id: Some(turn.into()),
                turn_patch: Some(diff.into()),
                ..Default::default()
            },
        })?;
    }
    assert_eq!(state.turn_patches["a"], "");
    assert_eq!(state.turn_patches["b"], "independent");
    assert_eq!(state.activity.len(), 2);
    Ok(())
}

#[test]
fn text_requires_an_open_question_and_withdrawal_invalidates_replies() -> Result<(), StateError> {
    let mut state = ChatState::default();
    let mut pending = question();
    let id = pending.id.clone();
    let reply = ChatEvent::DecisionReplied {
        decision_id: id.clone(),
        text: "  my answer  ".into(),
    };
    state.apply(&ChatEvent::DecisionRequested {
        decision: pending.clone(),
    })?;
    assert_eq!(state.apply(&reply), Err(StateError::ChoiceRequired));
    state.apply(&ChatEvent::DecisionWithdrawn {
        decision_id: id.clone(),
    })?;
    assert_eq!(state.apply(&reply), Err(StateError::StaleDecision));
    pending.accepts_text = true;
    pending.max_reply_chars = Some(13);
    assert!(pending.validate_reply(&"é".repeat(13)).is_ok());
    assert_eq!(
        pending.validate_reply(&"é".repeat(14)),
        Err(StateError::ReplyTooLong { limit: 13 })
    );
    state.apply(&ChatEvent::DecisionRequested { decision: pending })?;
    assert_eq!(
        state.apply(&ChatEvent::DecisionReplied {
            decision_id: id,
            text: " ".into()
        }),
        Err(StateError::EmptyReply)
    );
    state.apply(&reply)?;
    assert_eq!(
        state.messages.last().map(|entry| entry.text.as_str()),
        Some("  my answer  ")
    );
    assert!(state.pending.is_none());
    Ok(())
}

#[test]
fn conflicting_answer_leaves_pending_request_intact() -> Result<(), StateError> {
    let mut chat = ChatState::default();
    let pending = question();
    chat.apply(&ChatEvent::DecisionRequested {
        decision: pending.clone(),
    })?;
    let request_position = chat.sequence;
    chat.apply(&ChatEvent::Notice {
        resolved_recovery: None,
        text: pending.prompt.clone(),
    })?;
    assert_eq!(chat.pending_sequence, Some(request_position));
    let before = chat.clone();
    for (id, choice, expected) in [
        ("other", "deny-once", StateError::StaleDecision),
        ("request-1", "yes", StateError::UnknownOption),
    ] {
        let event = ChatEvent::DecisionAnswered {
            decision_id: DecisionId(id.into()),
            option_id: choice.into(),
        };
        assert_eq!(chat.apply(&event), Err(expected));
        assert_eq!(chat, before);
    }
    let answer = ChatEvent::DecisionAnswered {
        decision_id: pending.id,
        option_id: "deny-once".into(),
    };
    chat.apply(&answer)?;
    assert_eq!(chat.status, TurnStatus::Running);
    assert!(chat.pending.is_none());
    assert_eq!(chat.apply(&answer), Err(StateError::StaleDecision));
    assert!(chat.pending_sequence.is_none());
    Ok(())
}

#[test]
fn reconnect_and_live_stream_project_identical_history() -> Result<(), StateError> {
    let events = [
        ChatEvent::TurnStarted {
            turn_id: TurnId("1".into()),
        },
        ChatEvent::AssistantDelta { text: "Caf".into() },
        ChatEvent::AssistantDelta {
            text: "é\n".into()
        },
        ChatEvent::ToolActivity {
            text: "Read Cargo.toml".into(),
        },
        ChatEvent::AssistantDelta {
            text: "Done.".into(),
        },
        ChatEvent::TurnFinished,
        ChatEvent::Notice {
            resolved_recovery: None,
            text: "Background operation completed.".into(),
        },
    ];
    let mut live = ChatState::default();
    for event in &events {
        live.apply(event)?
    }
    for cut in 0..=events.len() {
        let mut reconnected = ChatState::default();
        for event in &events[..cut] {
            reconnected.apply(event)?
        }
        for event in &events[cut..] {
            reconnected.apply(event)?
        }
        assert_eq!(reconnected, live);
    }
    assert_eq!(live.messages.len(), 4);
    assert_eq!(live.messages[0].text, "Café\n");
    assert_eq!(live.messages[1].role, Role::Tool);
    assert_eq!(live.status, TurnStatus::Idle);
    Ok(())
}

#[test]
fn uncertain_delivery_expires_old_approval() -> Result<(), StateError> {
    let mut chat = ChatState::default();
    chat.apply(&ChatEvent::DecisionRequested {
        decision: question(),
    })?;
    chat.apply(&ChatEvent::DeliveryUnconfirmed {
        reason: "Host restarted".into(),
    })?;
    assert!(matches!(chat.status, TurnStatus::Unconfirmed { .. }));
    assert!(chat.pending.is_none());
    Ok(())
}

#[test]
fn activity_updates_keep_their_position_and_metadata_does_not_fragment_output()
-> Result<(), StateError> {
    use agent_chat_core::{ActivityItem, ActivityKind, PromptPart};
    let mut chat = ChatState::default();
    let parts = vec![PromptPart::Resource {
        path: "src/lib.rs".into(),
    }];
    chat.apply(&ChatEvent::PromptSubmitted {
        parts: parts.clone(),
    })?;
    chat.apply(&ChatEvent::ProviderTurn {
        id: "native-1".into(),
    })?;
    let mut item = ActivityItem {
        id: "command".into(),
        kind: ActivityKind::Command,
        title: "Build".into(),
        status: "running".into(),
        ..ActivityItem::default()
    };
    chat.apply(&ChatEvent::Activity { item: item.clone() })?;
    chat.apply(&ChatEvent::AssistantDelta {
        text: "Build ".into(),
    })?;
    chat.apply(&ChatEvent::Context {
        used: 64,
        capacity: Some(128),
    })?;
    item.status = "completed".into();
    chat.apply(&ChatEvent::Activity { item: item.clone() })?;
    chat.apply(&ChatEvent::AssistantDelta {
        text: "finished.".into(),
    })?;
    chat.apply(&ChatEvent::TurnFinished)?;
    assert_eq!(chat.prompt_parts.get(&1), Some(&parts));
    assert_eq!(chat.activity, [item]);
    assert_eq!(chat.activity_sequences, [3]);
    assert_eq!(chat.message_sequences, [1, 4]);
    assert_eq!(chat.messages[1].text, "Build finished.");
    assert_eq!(chat.checkpoints, [8]);
    assert_eq!(chat.provider_turn, None);
    Ok(())
}
