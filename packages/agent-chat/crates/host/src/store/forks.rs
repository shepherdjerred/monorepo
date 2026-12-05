use super::*;
use agent_chat_protocol::ForkChat;

#[derive(serde::Serialize, serde::Deserialize)]
pub(crate) struct ForkSource {
    pub(crate) child: ChatId,
    pub(crate) provider: String,
    pub(crate) session: String,
    pub(crate) turn: String,
    pub(crate) directory: PathBuf,
}

pub(crate) enum ForkReservation {
    Ready(ChatSummary),
    New(ForkSource),
}

impl Store {
    pub(crate) fn reserve_fork(
        &self,
        source: &ChatId,
        request: &ForkChat,
    ) -> ApiResult<ForkReservation> {
        if request.command_id.0.is_empty()
            || request.command_id.0.len() > 128
            || request.title.trim().is_empty()
            || request.title.len() > 500
        {
            return Err(HostError::invalid(
                "provide a command ID and a short fork title",
            ));
        }
        self.write(|db| {
            let original = read_chat(db, source)?;
            let body = encode(request)?;
            let prior: Option<(String, String, String, bool)> = db
                .query_row("SELECT source,body,child,done FROM forks WHERE creation_id=?1", [&request.command_id.0], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
                })
                .optional()?;
            if let Some((id, payload, child, done)) = prior {
                if id != source.0 || payload != body {
                    return Err(HostError::conflict("fork command ID is already in use"));
                }
                if done {
                    return Ok(ForkReservation::Ready(read_chat(db, &ChatId(child))?));
                }
                return Err(HostError::conflict("the provider did not confirm the previous fork; this operation cannot safely be repeated"));
            }
            if !prompts::capabilities(db, source)?.fork {
                return Err(HostError::unavailable("the provider does not support an exact session fork"));
            }
            if db.query_one("SELECT EXISTS(SELECT 1 FROM chats WHERE creation_id=?1)",[&request.command_id.0],|r|r.get::<_,bool>(0))? {
                return Err(HostError::conflict("this ID was already used to create a chat"));
            }
            let seq = i64::try_from(request.sequence)
                .map_err(|_| HostError::invalid("invalid fork checkpoint"))?;
            let kind: Option<String> = db
                .query_row("SELECT json_extract(body,'$.type') FROM events WHERE chat=?1 AND seq=?2", params![source.0, seq], |r| r.get(0))
                .optional()?;
            if kind.is_none() {
                return Err(HostError::invalid("unknown fork checkpoint"));
            }
            // Accept a completed turn boundary and its trailing catalog/status notices.
            // A mid-turn sequence cannot represent a lastTurnId checkpoint.
            let finished: Option<i64> =
                db.query_one("SELECT max(seq) FROM events WHERE chat=?1 AND seq<=?2 AND
                    json_extract(body,'$.type')='turn_finished'", params![source.0, seq], |r| r.get(0))?;
            let finished = finished
                .ok_or_else(|| HostError::invalid("select a provider-confirmed completed turn"))?;
            let changed: bool =
                db.query_one("SELECT EXISTS(SELECT 1 FROM events WHERE chat=?1 AND seq BETWEEN ?2+1
                    AND ?3 AND json_extract(body,'$.type') NOT IN
                    ('capabilities','queue_changed','context','notice','control_failed'))", params![source.0, finished, seq], |r| r.get(0))?;
            if changed {
                return Err(HostError::invalid(
                    "this position is not a completed provider turn",
                ));
            }
            let turn: Option<String> = db
                .query_row("SELECT json_extract(body,'$.id') FROM events WHERE chat=?1 AND seq < ?2
                    AND seq > coalesce((SELECT max(seq) FROM events WHERE chat=?1 AND
                    seq<?2 AND json_extract(body,'$.type')='turn_started'),0) AND
                    json_extract(body,'$.type')='provider_turn' ORDER BY seq DESC LIMIT 1", params![source.0, finished], |r| r.get(0))
                .optional()?;
            let turn = turn.ok_or_else(|| {
                HostError::unavailable("this turn has no provider fork checkpoint")
            })?;
            let (session, directory, origin): (Option<String>, String, String) =
                db.query_one("SELECT resume,directory,request FROM chats WHERE id=?1", [&source.0], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?))
                })?;
            let session =
                session.ok_or_else(|| HostError::unavailable("provider session is unavailable"))?;
            let child = ChatId(random_id());
            let mut create: CreateChat = decode(origin)?;
            create.command_id = request.command_id.clone();
            create.title = request.title.clone();
            db.execute(
                "INSERT INTO
                    chats(id,creation_id,request,project,provider,title,status,directory,fork_source,fork_seq)
                    VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
                params![
                    child.0,
                    request.command_id.0,
                    encode(&create)?,
                    original.project_id,
                    original.provider_id,
                    request.title,
                    encode(&TurnStatus::Idle)?,
                    directory,
                    source.0,
                    seq
                ],
            )?;
            db.execute(
                "INSERT INTO forks(creation_id,source,body,child) VALUES(?1,?2,?3,?4)",
                params![request.command_id.0, source.0, body, child.0],
            )?;
            Ok(ForkReservation::New(ForkSource {
                child,
                provider: original.provider_id,
                session,
                turn,
                directory: directory.into(),
            }))
        })
    }

    pub(crate) fn confirm_fork(
        &self,
        source: &ChatId,
        child: &ChatId,
        seq: u64,
        session: &str,
    ) -> ApiResult<ChatSummary> {
        self.write(|db| {
            read_chat(db, source)?;
            // Regenerating the next source prompt may reference an attachment first
            // submitted after this boundary. Only the binding is copied, never the bytes.
            db.execute(
                "INSERT INTO attachments(chat,id,blob,name,mime) SELECT
                    ?1,id,blob,name,mime FROM attachments WHERE chat=?2",
                params![child.0, source.0],
            )?;
            let mut stmt =
                db.prepare("SELECT body FROM events WHERE chat=?1 AND seq<=?2 ORDER BY seq")?;
            let mut rows = stmt.query(params![
                source.0,
                i64::try_from(seq).context("fork sequence exceeds storage")?
            ])?;
            while let Some(row) = rows.next()? {
                let mut event: ChatEvent = decode(row.get(0)?)?;
                if matches!(event, ChatEvent::QueueChanged { .. }) {
                    continue;
                }
                // The parent's activity is part of the branch history. Only
                // the child provider process can advertise live task handles.
                if let ChatEvent::Activity { item } = &mut event {
                    item.actions.clear();
                }
                append(db, child, &event)?;
            }
            db.execute(
                "UPDATE chats SET ready=1,resume=?2 WHERE id=?1",
                params![child.0, session],
            )?;
            db.execute("UPDATE forks SET done=1 WHERE child=?1", [&child.0])?;
            read_chat(db, child)
        })
    }
}
