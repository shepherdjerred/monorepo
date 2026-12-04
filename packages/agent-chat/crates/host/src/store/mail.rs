use super::*;
use agent_chat_protocol::{
    ActivityItem, ActivityKind, AgentMessage, AgentSend, LinkedHost, MessageStatus, PromptPart,
    QueuedPrompt,
};
use rusqlite::Row;
use serde::Deserialize;
use std::time::{SystemTime, UNIX_EPOCH};

pub(crate) const BATCH: &str = "agent-batch:";
pub(crate) const STEER: &str = "agent-steer:";
pub(crate) fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

const FIELDS: &str = "seq,id,sender,request_key,recipient,body,steer,status,detail,expected_turn";

#[derive(Clone)]
pub(crate) struct Stored {
    pub(crate) message: AgentMessage,
    pub(crate) expected: Option<String>,
}

fn row(r: &Row<'_>) -> rusqlite::Result<Stored> {
    let status = match r.get::<_, String>(7)?.as_str() {
        "outbox" => MessageStatus::Outbox,
        "queued" => MessageStatus::Queued,
        "dispatching" => MessageStatus::Dispatching,
        "delivered" => MessageStatus::Delivered,
        "rejected" => MessageStatus::Rejected,
        "unconfirmed" => MessageStatus::Unconfirmed,
        other => {
            return Err(rusqlite::Error::FromSqlConversionFailure(
                7,
                rusqlite::types::Type::Text,
                format!("unknown stored message status {other}").into(),
            ));
        }
    };
    let seq: i64 = r.get(0)?;
    let sequence =
        u64::try_from(seq).map_err(|_| rusqlite::Error::IntegralValueOutOfRange(0, seq))?;
    Ok(Stored {
        message: AgentMessage {
            sequence,
            id: r.get(1)?,
            from: r.get(2)?,
            key: r.get(3)?,
            to: r.get(4)?,
            text: r.get(5)?,
            steer: r.get(6)?,
            status,
            detail: r.get(8)?,
        },
        expected: r.get(9)?,
    })
}

fn get(db: &Connection, id: &str) -> ApiResult<Stored> {
    db.query_row(
        &format!("SELECT {FIELDS} FROM mail_messages WHERE id=?1"),
        [id],
        row,
    )
    .optional()?
    .ok_or_else(|| HostError::not_found("unknown message"))
}

pub(crate) struct Peer {
    pub(crate) info: LinkedHost,
    pub(crate) token: String,
}
#[derive(Serialize, Deserialize)]
struct Mailbox {
    host_id: String,
    chat_id: String,
    token: String,
    endpoint_file: PathBuf,
}

impl Store {
    pub(crate) fn mailbox(&self, state: &Path, chat: &ChatId) -> ApiResult<PathBuf> {
        if Uuid::parse_str(&chat.0).is_err() {
            return Err(HostError::invalid("invalid chat identity"));
        }
        let path = state.join(format!("mailbox-{}.json", chat.0));
        self.write(|db| {
            let found: bool = db.query_one(
                "SELECT EXISTS(SELECT 1 FROM chats WHERE id=?1)",
                [&chat.0],
                |r| r.get(0),
            )?;
            if !found {
                return Err(HostError::not_found("unknown chat"));
            }
            let pin = crate::identity::fingerprint(state)?;
            let id = crate::messaging::host_id(&pin);
            let content: Mailbox = match std::fs::read(&path) {
                Ok(bytes) => serde_json::from_slice(&bytes).map_err(anyhow::Error::from)?,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    let content = Mailbox {
                        host_id: id.clone(),
                        chat_id: chat.0.clone(),
                        token: crate::messaging::secret(),
                        endpoint_file: state.join("mail-endpoint.json"),
                    };
                    crate::identity::private_json(&path, &content)?;
                    content
                }
                Err(e) => return Err(anyhow::Error::from(e).into()),
            };
            if content.host_id != id || content.chat_id != chat.0 {
                return Err(HostError::conflict("mailbox identity mismatch"));
            }
            db.execute(
                "INSERT INTO mail_keys(chat,hash) VALUES(?1,?2)
                 ON CONFLICT(chat) DO UPDATE SET hash=excluded.hash",
                params![chat.0, digest(&content.token)],
            )?;
            Ok(path)
        })
    }

    pub(crate) fn agent_identity(&self, token: &str) -> ApiResult<ChatId> {
        self.read(|db| {
            db.query_row(
                "SELECT chat FROM mail_keys JOIN chats ON id=chat
                 WHERE hash=?1 AND ready=1 AND archived=0",
                [digest(token)],
                |r| Ok(ChatId(r.get(0)?)),
            )
            .optional()?
            .ok_or_else(HostError::unauthorized)
        })
    }
    pub(crate) fn peer_identity(&self, token: &str) -> ApiResult<String> {
        self.read(|db| {
            db.query_row(
                "SELECT id FROM mail_peers WHERE incoming=?1",
                [digest(token)],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(HostError::unauthorized)
        })
    }
    pub(crate) fn peers(&self) -> ApiResult<Vec<Peer>> {
        self.read(|db| {
            let mut s = db.prepare("SELECT host,outgoing FROM mail_peers ORDER BY id")?;
            let rows = s.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            rows.map(|r| {
                let (host, token) = r?;
                Ok(Peer {
                    info: decode(host)?,
                    token,
                })
            })
            .collect()
        })
    }
    pub(crate) fn peer(&self, id: &str) -> ApiResult<Peer> {
        self.peers()?
            .into_iter()
            .find(|p| p.info.id == id)
            .ok_or_else(|| HostError::not_found("host is not directly linked"))
    }
    pub(crate) fn invite(&self, code: &str) -> ApiResult<()> {
        self.write(|db| {
            db.execute("DELETE FROM mail_invites WHERE expires<?1", [now()])?;
            db.execute(
                "INSERT INTO mail_invites(hash,expires) VALUES(?1,?2)",
                params![digest(code), now() + 300_000],
            )?;
            Ok(())
        })
    }
    pub(crate) fn check_invite(&self, code: &str, host: &LinkedHost, token: &str) -> ApiResult<()> {
        let enrollment = enrollment_key(host, token)?;
        self.read(|db| {
            let present: bool = db.query_one(
                "SELECT EXISTS(SELECT 1 FROM mail_invites WHERE hash=?1 AND expires>=?2
                  AND (enrollment IS NULL OR enrollment=?3))",
                params![digest(code), now(), enrollment],
                |r| r.get(0),
            )?;
            if present {
                Ok(())
            } else {
                Err(HostError::unauthorized())
            }
        })
    }
    pub(crate) fn pending_link(&self, id: &str, request: &str) -> ApiResult<String> {
        self.write(|db| {
            let old: Option<(String, String)> = db
                .query_row(
                    "SELECT request,secret FROM mail_links_pending WHERE id=?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            if let Some((prior, secret)) = old
                && prior == request
            {
                return Ok(secret);
            }
            let token = crate::messaging::secret();
            db.execute(
                "INSERT OR REPLACE INTO mail_links_pending VALUES(?1,?2,?3)",
                params![id, request, token],
            )?;
            Ok(token)
        })
    }
    pub(crate) fn prove(&self, id: &str, token: &str) -> ApiResult<()> {
        self.read(|db| {
            let authorized: bool = db.query_one(
                "SELECT EXISTS(SELECT 1 FROM mail_links_pending WHERE id=?1 AND secret=?2)
                     OR EXISTS(SELECT 1 FROM mail_peers WHERE id=?1 AND incoming=?3)",
                params![id, token, digest(token)],
                |r| r.get(0),
            )?;
            if authorized {
                Ok(())
            } else {
                Err(HostError::unauthorized())
            }
        })
    }
    pub(crate) fn enroll(&self, code: &str, host: &LinkedHost, token: &str) -> ApiResult<String> {
        self.write(|db| {
            let hash = digest(code);
            let prior: Option<(Option<String>, Option<String>)> = db
                .query_row(
                    "SELECT enrollment,response FROM mail_invites WHERE hash=?1 AND expires>=?2",
                    params![hash, now()],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let (request, response) = prior.ok_or_else(HostError::unauthorized)?;
            let payload = enrollment_key(host, token)?;
            if let Some(prior) = request {
                if prior != payload {
                    return Err(HostError::unauthorized());
                }
                return response.ok_or_else(HostError::unauthorized);
            }
            let inbound = crate::messaging::secret();
            save_peer(db, host, &inbound, token)?;
            db.execute(
                "UPDATE mail_invites SET enrollment=?2,response=?3 WHERE hash=?1",
                params![hash, payload, inbound],
            )?;
            Ok(inbound)
        })
    }
    pub(crate) fn complete_link(
        &self,
        peer: &LinkedHost,
        inbound: &str,
        outbound: &str,
    ) -> ApiResult<()> {
        self.write(|db| {
            let claimed = db.execute(
                "DELETE FROM mail_links_pending WHERE id=?1 AND secret=?2",
                params![peer.id, inbound],
            )?;
            if claimed == 0 {
                let already: bool = db.query_one(
                    "SELECT EXISTS(SELECT 1 FROM mail_peers
                     WHERE id=?1 AND incoming=?2 AND outgoing=?3)",
                    params![peer.id, digest(inbound), outbound],
                    |r| r.get(0),
                )?;
                return if already {
                    Ok(())
                } else {
                    Err(HostError::conflict(
                        "This host link was cancelled or replaced",
                    ))
                };
            }
            save_peer(db, peer, inbound, outbound)?;
            Ok(())
        })
    }
    pub(crate) fn unlink(&self, id: &str) -> ApiResult<()> {
        self.write(|db| {
            db.execute("INSERT OR IGNORE INTO mail_revocations(token,host) SELECT outgoing,host FROM mail_peers WHERE id=?1", [id])?;
            unlink(db, id)
        })
    }
    pub(crate) fn peer_unlink(&self, token: &str) -> ApiResult<()> {
        self.write(|db| {
            let id: String = db
                .query_row(
                    "SELECT id FROM mail_peers WHERE incoming=?1",
                    [digest(token)],
                    |r| r.get(0),
                )
                .optional()?
                .ok_or_else(HostError::unauthorized)?;
            unlink(db, &id)
        })
    }
    pub(crate) fn revocations(&self) -> ApiResult<Vec<Peer>> {
        self.read(|db| {
            let mut q =
                db.prepare("SELECT host,token FROM mail_revocations WHERE due<=?1 LIMIT 16")?;
            let mut rows = q.query([now()])?;
            let mut result = Vec::new();
            while let Some(r) = rows.next()? {
                result.push(Peer {
                    info: decode(r.get(0)?)?,
                    token: r.get(1)?,
                });
            }
            Ok(result)
        })
    }
    pub(crate) fn revoke_result(&self, token: &str, done: bool) -> ApiResult<()> {
        self.write(|db| {
            if done {
                db.execute("DELETE FROM mail_revocations WHERE token=?1", [token])?;
            } else {
                db.execute(
                    "UPDATE mail_revocations SET due=?2 WHERE token=?1",
                    params![token, now() + 5000],
                )?;
            }
            Ok(())
        })
    }
    /// Reserve an immutable submission key before touching the wire. A receiver
    /// also verifies the global ID, so a lost ACK cannot enqueue a second copy.
    pub(crate) fn reserve_message(
        &self,
        from: &str,
        s: &AgentSend,
        remote_id: Option<&str>,
    ) -> ApiResult<(Stored, bool)> {
        self.write(|db| {
            let lookup =
                format!("SELECT {FIELDS} FROM mail_messages WHERE sender=?1 AND request_key=?2");
            let prior = db
                .query_row(&lookup, params![from, s.key], row)
                .optional()?;
            if let Some(stored) = prior {
                let m = &stored.message;
                if m.to != s.to
                    || m.text != s.text
                    || m.steer != s.steer
                    || stored.expected != s.expected_turn
                    || remote_id.is_some_and(|id| m.id != id)
                {
                    return Err(HostError::conflict(
                        "message key already identifies a different submission",
                    ));
                }
                return Ok((stored, false));
            }
            if let Some(other) = remote_id
                && db.query_one(
                    "SELECT EXISTS(SELECT 1 FROM mail_messages WHERE id=?1)",
                    [other],
                    |r| r.get::<_, bool>(0),
                )?
            {
                return Err(HostError::conflict(
                    "message ID already belongs to another submission",
                ));
            }
            let id = remote_id.map_or_else(random_id, str::to_owned);
            db.execute(
                "INSERT INTO mail_messages
                  (id,sender,request_key,recipient,body,steer,expected_turn,status)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,'outbox')",
                params![id, from, s.key, s.to, s.text, s.steer, s.expected_turn],
            )?;
            Ok((get(db, &id)?, true))
        })
    }
    pub(crate) fn message(&self, id: &str) -> ApiResult<Stored> {
        self.read(|db| get(db, id))
    }
    pub(crate) fn list_mail(
        &self,
        address: &str,
        inbox: bool,
        after: u64,
    ) -> ApiResult<Vec<AgentMessage>> {
        let after =
            i64::try_from(after).map_err(|_| HostError::invalid("invalid mailbox cursor"))?;
        let field = if inbox { "recipient" } else { "sender" };
        self.read(|db| {
            let mut stmt = db.prepare(&format!("SELECT {FIELDS} FROM mail_messages WHERE {field}=?1 AND seq>?2 ORDER BY seq LIMIT 256"))?;
            Ok(stmt.query_map(params![address, after], row)?.map(|r| r.map(|s| s.message)).collect::<rusqlite::Result<_>>()?)
        })
    }
    pub(crate) fn deliveries(&self, local: &str) -> ApiResult<Vec<Stored>> {
        self.read(|db| {
            let mut q = db.prepare(&format!(
                "SELECT {FIELDS} FROM mail_messages m WHERE sender LIKE ?1 AND recipient NOT LIKE ?1 AND retry_at<=?2
                AND (status IN ('outbox','queued','dispatching') OR (steer AND status='unconfirmed' AND
                    EXISTS(SELECT 1 FROM mail_peers p WHERE p.id=substr(m.recipient,1,instr(m.recipient,'/')-1))))
                AND (status!='outbox' OR steer OR NOT EXISTS(SELECT 1 FROM mail_messages older
                    WHERE older.sender=m.sender AND older.recipient=m.recipient AND older.seq<m.seq
                    AND older.status='outbox' AND NOT older.steer AND older.retry_at>?2))
                ORDER BY seq LIMIT 128"
            ))?;
            Ok(q.query_map(params![format!("{local}/%"), now()], row)?.collect::<rusqlite::Result<_>>()?)
        })
    }
    pub(crate) fn interrupted_submissions(&self, local: &str) -> ApiResult<()> {
        self.write(|db| {
            let prefix=format!("{local}/%");
            db.execute("UPDATE mail_messages SET status='rejected',detail=?1
                        WHERE status='outbox' AND steer",
                ["Coordinator restarted before a live steering attempt"])?;
            db.execute("UPDATE mail_messages SET status='unconfirmed',detail=?1
                        WHERE status='dispatching' AND steer AND recipient LIKE ?2
                          AND NOT EXISTS(SELECT 1 FROM operations WHERE id=?3||mail_messages.id)",
                params!["Coordinator restarted during steering",prefix,STEER])?;
            db.execute("UPDATE mail_messages SET status='unconfirmed',detail=?1
                        WHERE status='dispatching' AND steer AND sender LIKE ?2 AND recipient NOT LIKE ?2",
                params!["Coordinator restarted before the peer acknowledged steering",prefix])?;
            Ok(())
        })
    }
    pub(crate) fn local_outbox(&self, local: &str) -> ApiResult<Vec<Stored>> {
        self.read(|db| {
            let mut q = db.prepare(&format!(
                "SELECT {FIELDS} FROM mail_messages WHERE recipient LIKE ?1
                 AND status='outbox' AND NOT steer ORDER BY seq LIMIT 128"
            ))?;
            Ok(q.query_map([format!("{local}/%")], row)?
                .collect::<rusqlite::Result<_>>()?)
        })
    }
    pub(crate) fn reject_admission(&self, id: &str, reason: &str) -> ApiResult<AgentMessage> {
        self.write(|db| {
            db.execute("UPDATE mail_messages SET status='rejected',detail=?2 WHERE id=?1 AND status='outbox'", params![id, reason])?;
            Ok(get(db, id)?.message)
        })
    }
    pub(crate) fn retry_later(&self, id: &str) -> ApiResult<()> {
        self.write(|db| {
            db.execute(
                "UPDATE mail_messages SET retry_at=?2 WHERE id=?1",
                params![id, now() + 3000],
            )?;
            Ok(())
        })
    }
    pub(crate) fn update_mail(
        &self,
        id: &str,
        status: MessageStatus,
        detail: Option<&str>,
    ) -> ApiResult<AgentMessage> {
        let code = serde_json::to_value(status).map_err(anyhow::Error::from)?;
        self.write(|db| {
            db.execute(
                "UPDATE mail_messages SET status=?2,detail=?3,retry_at=?4
                 WHERE id=?1 AND status NOT IN ('delivered','rejected')",
                params![id, code.as_str(), detail, now() + 1000],
            )?;
            Ok(get(db, id)?.message)
        })
    }
    /// Recheck the link lease before each network write, including retries.
    pub(crate) fn attempt(&self, peer: &Peer, id: &str) -> ApiResult<()> {
        self.write(|db| {
            let valid: bool = db.query_one(
                "SELECT EXISTS(SELECT 1 FROM mail_peers WHERE id=?1 AND outgoing=?2)",
                params![peer.info.id, peer.token],
                |r| r.get(0),
            )?;
            if !valid {
                return Err(HostError::conflict("This link is no longer current"));
            }
            db.execute("INSERT OR IGNORE INTO mail_attempts(id) VALUES(?1)", [id])?;
            Ok(())
        })
    }
    pub(crate) fn accept_mail(&self, chat: &ChatId, id: &str) -> ApiResult<(AgentMessage, bool)> {
        self.write(|db| {
            let summary = read_chat(db, chat)?;
            let archived: bool = db.query_one("SELECT archived FROM chats WHERE id=?1", [&chat.0], |r| r.get(0))?;
            if archived {
                return Err(HostError::conflict("target chat is archived"));
            }
            let stored = get(db, id)?;
            if stored.message.status != MessageStatus::Outbox {
                return Ok((stored.message, false));
            }
            if stored.message.steer {
                let turn: Option<String> = db.query_one("SELECT provider_turn FROM chats WHERE id=?1", [&chat.0], |r| r.get(0))?;
                if summary.status != TurnStatus::Running || turn != stored.expected || !prompts::capabilities(db, chat)?.steer {
                    return Err(HostError::conflict("steering is unavailable for the observed turn"));
                }
                db.execute("UPDATE mail_messages SET status='dispatching',batch=?2 WHERE id=?1", params![id, format!("{STEER}{chat}")])?;
            } else {
                let prior: bool = db.query_one(
                    "SELECT EXISTS(SELECT 1 FROM mail_messages earlier JOIN mail_messages current
                      ON earlier.sender=current.sender AND earlier.recipient=current.recipient
                      WHERE current.id=?1 AND earlier.seq<current.seq AND earlier.status='outbox' AND NOT earlier.steer)",
                    [id],
                    |r| r.get(0),
                )?;
                if prior {
                    return Ok((stored.message, false));
                }
                // Freeze membership at the original idle deadline even when the
                // worker has not yet acquired its dispatch lock.
                if summary.status == TurnStatus::Idle {
                    db.execute("UPDATE mail_batches SET sealed=2 WHERE chat=?1 AND sealed=0 AND due>0 AND due<=?2", params![chat.0, now()])?;
                }
                let pending: Option<String> = db.query_row("SELECT id FROM mail_batches WHERE chat=?1 AND sealed=0", [&chat.0], |r| r.get(0)).optional()?;
                let mut queue = prompts::queue(db, chat)?;
                let batch = match pending {
                    Some(batch) => batch,
                    None => {
                        let batch = format!("{BATCH}{}", random_id());
                        let wait = if summary.status == TurnStatus::Idle { 1000 } else { 0 };
                        let due = if wait == 0 { 0 } else { now() + wait };
                        db.execute("INSERT INTO mail_batches(id,chat,due) VALUES(?1,?2,?3)", params![batch, chat.0, due])?;
                        queue.push(QueuedPrompt { id: batch.clone(), parts: Vec::new() });
                        batch
                    }
                };
                let mut members = batch_messages(db, &batch)?;
                if members.len() >= 256 {
                    return Err(HostError::conflict("pending agent message batch is full"));
                }
                members.push(stored.message);
                prompts::validate_parts(db, chat, &input(&members)?, false)?;
                db.execute("UPDATE mail_messages SET batch=?2,status='queued' WHERE id=?1", params![id, batch])?;
                let entry = queue.iter_mut().find(|q| q.id == batch).context("pending agent batch missing from queue")?;
                entry.parts = vec![PromptPart::Text { text: format!("Agent messages ({})", members.len()) }];
                append(db, chat, &prompts::queue_update(db, chat, queue)?)?;
            }
            Ok((get(db, id)?.message, true))
        })
    }
    pub(crate) fn ready_mail(&self, chat: Option<&ChatId>) -> ApiResult<Vec<ChatId>> {
        self.read(|db| {
            let mut q = db.prepare(
                "SELECT c.id FROM mail_batches b JOIN chats c ON c.id=b.chat
                 WHERE b.sealed IN (0,2) AND b.due<=?1 AND c.ready=1 AND c.archived=0
                   AND json_extract(c.status,'$.kind')='idle' AND (?2 IS NULL OR c.id=?2)
                   AND json_extract(c.queue,'$[0].id')=b.id AND NOT EXISTS(
                     SELECT 1 FROM operations o WHERE o.chat=c.id
                     AND json_extract(action,'$.control.type')='compact')",
            )?;
            Ok(q.query_map(params![now(), chat.map(|id| &id.0)], |r| {
                Ok(ChatId(r.get(0)?))
            })?
            .collect::<rusqlite::Result<_>>()?)
        })
    }
    pub(crate) fn reject_ready_batch(&self, chat: &ChatId, reason: &str) -> ApiResult<()> {
        self.write(|db| {
            let mut queue = prompts::queue(db, chat)?;
            if let Some(q) = queue.first()
                && q.id.starts_with(BATCH)
            {
                cancel_batch(db, &q.id, reason)?;
                queue.remove(0);
                append(db, chat, &prompts::queue_update(db, chat, queue)?)?;
                append(
                    db,
                    chat,
                    &ChatEvent::ControlFailed {
                        reason: reason.into(),
                    },
                )?;
            }
            Ok(())
        })
    }
}

fn unlink(db: &Transaction<'_>, id: &str) -> ApiResult<()> {
    db.execute("DELETE FROM mail_peers WHERE id=?1", [id])?;
    db.execute("DELETE FROM mail_links_pending WHERE id=?1", [id])?;
    let prefix = format!("{id}/%");
    db.execute(
        "DELETE FROM mail_invites WHERE enrollment LIKE ?1",
        [&prefix],
    )?;
    db.execute(
        "UPDATE mail_messages SET status='rejected',detail='Peer unlinked before submission'
        WHERE recipient LIKE ?1 AND status='outbox' AND id NOT IN (SELECT id FROM mail_attempts)",
        [&prefix],
    )?;
    db.execute(
        "UPDATE mail_messages SET status='unconfirmed',detail='Peer unlinked before final confirmation'
        WHERE recipient LIKE ?1 AND status IN ('outbox','queued','dispatching')",
        [prefix],
    )?;
    Ok(())
}
fn enrollment_key(host: &LinkedHost, token: &str) -> ApiResult<String> {
    Ok(format!("{}/{}", host.id, digest(encode(&(host, token))?)))
}
fn save_peer(db: &Transaction<'_>, p: &LinkedHost, inbound: &str, outbound: &str) -> ApiResult<()> {
    db.execute(
        "INSERT INTO mail_peers(id,host,incoming,outgoing) VALUES(?1,?2,?3,?4)
                ON CONFLICT(id) DO UPDATE SET host=excluded.host,
                  incoming=excluded.incoming,outgoing=excluded.outgoing",
        params![p.id, encode(p)?, digest(inbound), outbound],
    )?;
    Ok(())
}
pub(super) fn cancel_batch(db: &Transaction<'_>, batch: &str, reason: &str) -> ApiResult<()> {
    db.execute(
        "UPDATE mail_messages SET status='rejected',detail=?2 WHERE batch=?1 AND status='queued'",
        params![batch, reason],
    )?;
    db.execute(
        "DELETE FROM mail_batches WHERE id=?1 AND sealed IN(0,2)",
        [batch],
    )?;
    Ok(())
}
pub(super) fn cancel_chat_batches(
    db: &Transaction<'_>,
    chat: &ChatId,
    reason: &str,
) -> ApiResult<()> {
    let mut queue = prompts::queue(db, chat)?;
    let mut changed = false;
    for entry in queue.iter().filter(|q| q.id.starts_with(BATCH)) {
        cancel_batch(db, &entry.id, reason)?;
        changed = true;
    }
    if changed {
        queue.retain(|q| !q.id.starts_with(BATCH));
        append(db, chat, &prompts::queue_update(db, chat, queue)?)?;
    }
    Ok(())
}
pub(crate) fn input(messages: &[AgentMessage]) -> ApiResult<Vec<PromptPart>> {
    let items: Vec<_> = messages
        .iter()
        .map(|m| serde_json::json!({"from":m.from,"message_id":m.id,"text":m.text}))
        .collect();
    let text = encode(&serde_json::json!({"kind":"agent_messages","messages":items}))?;
    Ok(vec![PromptPart::Text { text }])
}
fn activity(m: &AgentMessage, batch: Option<&str>) -> ChatEvent {
    ChatEvent::Activity {
        item: ActivityItem {
            id: format!("message:{}", m.id),
            kind: ActivityKind::Agent,
            title: format!("Message from {}", m.from),
            body: m.text.clone(),
            status: "completed".into(),
            parent_id: batch.map(str::to_owned),
            ..Default::default()
        },
    }
}
pub(super) fn seal(
    db: &Transaction<'_>,
    chat: &ChatId,
    id: &str,
) -> ApiResult<Option<Vec<PromptPart>>> {
    let changed = db.execute(
        "UPDATE mail_batches SET sealed=1 WHERE id=?1 AND chat=?2 AND due<=?3 AND sealed IN(0,2)",
        params![id, chat.0, now()],
    )?;
    if changed == 0 {
        return Ok(None);
    }
    let messages = batch_messages(db, id)?;
    for m in &messages {
        append(db, chat, &activity(m, Some(id)))?;
    }
    db.execute(
        "UPDATE mail_messages SET status='dispatching' WHERE batch=?1 AND status='queued'",
        [id],
    )?;
    Ok(Some(input(&messages)?))
}
fn batch_messages(db: &Connection, id: &str) -> ApiResult<Vec<AgentMessage>> {
    let mut stmt = db.prepare(&format!(
        "SELECT {FIELDS} FROM mail_messages WHERE batch=?1 AND status='queued' ORDER BY seq"
    ))?;
    Ok(stmt
        .query_map([id], row)?
        .map(|r| r.map(|s| s.message))
        .collect::<rusqlite::Result<_>>()?)
}
pub(super) fn finish_batch(
    db: &Transaction<'_>,
    chat: &ChatId,
    event: &ChatEvent,
) -> ApiResult<()> {
    let (status, detail) = match event {
        ChatEvent::TurnFinished => ("delivered", None),
        ChatEvent::Interrupted { reason } | ChatEvent::DeliveryUnconfirmed { reason } => {
            ("unconfirmed", Some(reason))
        }
        _ => return Ok(()),
    };
    db.execute(
        "UPDATE mail_messages SET status=?2,detail=?3 WHERE status='dispatching'
                AND batch IN (SELECT id FROM mail_batches WHERE chat=?1 AND sealed=1)",
        params![chat.0, status, detail],
    )?;
    db.execute(
        "DELETE FROM mail_batches WHERE chat=?1 AND sealed=1",
        [&chat.0],
    )?;
    Ok(())
}
pub(super) fn steer_outcome(
    db: &Transaction<'_>,
    id: &str,
    error: Option<&str>,
) -> ApiResult<ChatEvent> {
    let stored = get(db, id)?;
    let status = if error.is_some() {
        "rejected"
    } else {
        "delivered"
    };
    db.execute(
        "UPDATE mail_messages SET status=?2,detail=?3
                WHERE id=?1 AND steer AND status IN ('dispatching','unconfirmed')",
        params![id, status, error],
    )?;
    Ok(match error {
        Some(reason) => ChatEvent::ControlFailed {
            reason: reason.to_owned(),
        },
        None => activity(&stored.message, None),
    })
}
pub(super) fn lost_steers(db: &Transaction<'_>, chat: &ChatId, reason: &str) -> ApiResult<()> {
    db.execute(
        "UPDATE mail_messages SET status='unconfirmed',detail=?2
                WHERE steer=1 AND status='dispatching' AND batch=?1",
        params![format!("{STEER}{chat}"), reason],
    )?;
    Ok(())
}
#[cfg(test)]
mod tests;
