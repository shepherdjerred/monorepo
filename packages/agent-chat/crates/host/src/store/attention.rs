use super::*;
use agent_chat_protocol::{ActivityItem, ChatAttention, ChatState, WorkKind};
use std::collections::BTreeMap;

impl Store {
    pub(crate) fn attention(&self) -> ApiResult<Vec<ChatAttention>> {
        self.read(|connection| {
            // The coordinator and independent workers share this WAL database.
            // Both queries must observe the same committed decisions and activities.
            let db = connection.unchecked_transaction()?;
            rows(&db)
        })
    }
}

pub(crate) fn rows(db: &Connection) -> ApiResult<Vec<ChatAttention>> {
    let mut work = BTreeMap::<String, Vec<(u64, ActivityItem)>>::new();
    let mut stmt = db.prepare(
        "SELECT a.chat,a.first_seq,json_extract(e.body,'$.item.work'),
                        json_extract(e.body,'$.item.status'),
                        coalesce(json_extract(e.body,'$.item.waiting_on_work'),0)
                 FROM search_activity a JOIN events e ON (e.chat,e.seq)=(a.chat,a.latest)
                 WHERE json_extract(e.body,'$.item.work') IS NOT NULL
                    OR json_extract(e.body,'$.item.waiting_on_work')=1",
    )?;
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        let kind: Option<String> = r.get(2)?;
        let item = ActivityItem {
            work: kind
                .map(|k| serde_json::from_value::<WorkKind>(serde_json::Value::String(k)))
                .transpose()
                .map_err(anyhow::Error::from)?,
            status: r.get(3)?,
            waiting_on_work: r.get(4)?,
            ..Default::default()
        };
        if item.is_active_work() {
            work.entry(r.get(0)?)
                .or_default()
                .push((wire_sequence(r.get(1)?)?, item));
        }
    }
    let mut stmt = db.prepare("SELECT c.id,c.title,c.project,c.provider,c.status,c.pending_decision,p.name
                FROM chats c JOIN projects p ON p.id=c.project WHERE c.ready=1 ORDER BY c.updated_at DESC,c.id")?;
    let mut rows = stmt.query([])?;
    let mut result = Vec::new();
    while let Some(r) = rows.next()? {
        let chat = ChatSummary {
            id: ChatId(r.get(0)?),
            title: r.get(1)?,
            project_id: r.get(2)?,
            provider_id: r.get(3)?,
            status: decode(r.get(4)?)?,
        };
        let active = work.remove(&chat.id.0).unwrap_or_default();
        if chat.status == TurnStatus::Idle && active.is_empty() {
            continue;
        }
        let event = match chat.status {
            TurnStatus::Waiting { .. } => "decision_requested",
            TurnStatus::Interrupted { .. } => "interrupted",
            TurnStatus::Unconfirmed { .. } => "delivery_unconfirmed",
            TurnStatus::Running if active.iter().any(|(_, item)| item.waiting_on_work) => {
                "turn_started"
            }
            _ => "",
        };
        let sequence: u64 = if event.is_empty() {
            0
        } else {
            wire_sequence(db.query_one("SELECT seq FROM events WHERE chat=?1 AND json_extract(body,'$.type')=?2 ORDER BY seq DESC LIMIT 1",
                                 params![chat.id.0,event],|r|r.get(0))?)?
        };
        let mut projection = ChatState::default();
        projection.status = chat.status.clone();
        for (seq, mut item) in active {
            item.waiting_on_work &= seq >= sequence;
            projection.activity.push(item);
            projection.activity_sequences.push(seq);
        }
        let decision: Option<PendingDecision> =
            r.get::<_, Option<String>>(5)?.map(decode).transpose()?;
        let reason = match &chat.status {
            TurnStatus::Interrupted { reason } | TurnStatus::Unconfirmed { reason } => {
                reason.clone()
            }
            _ => decision
                .as_ref()
                .map(|d| d.prompt.clone())
                .unwrap_or_default(),
        };
        result.push(ChatAttention {
            agent: chat.provider_id.clone(),
            chat,
            project: r.get(6)?,
            state: projection.work_state(),
            request: decision.map(|d| d.kind),
            reason,
            sequence,
            children: projection.active_children(),
            commands: projection.active_commands(),
        });
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use agent_chat_protocol::{CommandId, DecisionOption, RequestKind, WorkState, WorkspaceMode};

    #[test]
    fn second_connection_observes_resolution_and_independent_background_work() -> anyhow::Result<()>
    {
        let tmp = tempfile::tempdir()?;
        let path = tmp.path().join("fixture.sqlite");
        let writer = Store::open(&path)?;
        let reader = Store::open(&path)?;
        let project = writer.register_project(tmp.path())?;
        let (chat, _) = writer.reserve_chat(
            &CreateChat {
                command_id: CommandId::new(),
                project_id: project.id,
                provider_id: "fixture".into(),
                title: "Review".into(),
                workspace: WorkspaceMode::Existing,
                model: None,
                mode: None,
            },
            true,
        )?;
        writer.finish_chat(&chat, tmp.path())?;
        assert!(reader.attention()?.is_empty());
        writer.record(
            &chat,
            &ChatEvent::TurnStarted {
                turn_id: TurnId("turn".into()),
            },
        )?;
        let mut child = ActivityItem {
            id: "child".into(),
            status: "running".into(),
            work: Some(WorkKind::Child),
            ..Default::default()
        };
        writer.record(
            &chat,
            &ChatEvent::Activity {
                item: child.clone(),
            },
        )?;
        assert_eq!(reader.attention()?[0].state, WorkState::Working);
        child.waiting_on_work = true;
        writer.record(
            &chat,
            &ChatEvent::Activity {
                item: child.clone(),
            },
        )?;
        assert_eq!(reader.attention()?[0].state, WorkState::WaitingOnWork);
        let decision = PendingDecision {
            id: DecisionId("request".into()),
            kind: RequestKind::ApproveCommand,
            prompt: "Run tests?".into(),
            options: vec![DecisionOption {
                id: "yes".into(),
                label: "Approve".into(),
            }],
            accepts_text: false,
            max_reply_chars: None,
        };
        writer.record(
            &chat,
            &ChatEvent::DecisionRequested {
                decision: decision.clone(),
            },
        )?;
        writer.record(
            &chat,
            &ChatEvent::AssistantDelta {
                text: "more".into(),
            },
        )?;
        let waiting = reader.attention()?.remove(0);
        assert_eq!(waiting.state, WorkState::WaitingForYou);
        assert_eq!(
            (waiting.sequence, waiting.children, waiting.request),
            (4, 1, Some(RequestKind::ApproveCommand))
        );
        writer.accept(
            &chat,
            &ChatCommand {
                id: CommandId::new(),
                action: Action::Answer {
                    decision_id: decision.id,
                    option_id: "yes".into(),
                },
            },
        )?;
        assert!(!reader.attention()?[0].needs_you());
        writer.record(&chat, &ChatEvent::TurnFinished)?;
        let idle = reader.attention()?.remove(0);
        assert_eq!((idle.state, idle.children), (WorkState::Ready, 1));
        child.status = "completed".into();
        writer.record(&chat, &ChatEvent::Activity { item: child })?;
        assert!(reader.attention()?.is_empty());
        writer.record(
            &chat,
            &ChatEvent::DeliveryUnconfirmed {
                reason: "Provider disconnected".into(),
            },
        )?;
        let uncertain = reader.attention()?.remove(0);
        assert!(uncertain.needs_you());
        assert_eq!(uncertain.reason, "Provider disconnected");
        Ok(())
    }
}
