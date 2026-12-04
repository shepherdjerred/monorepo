use std::{
    path::{Path, PathBuf},
    sync::Mutex,
};

use agent_chat_protocol::{
    Action, ChatCommand, ChatEvent, ChatId, ChatSummary, CommandReceipt, CreateChat, DecisionId,
    EVENT_PAGE_SIZE, PendingDecision, ProjectInfo, RecordedEvent, TurnId, TurnStatus,
};
use anyhow::{Context, Result};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde::{Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::error::HostError;

pub(crate) mod attention;
mod directory;
mod forks;
pub(crate) use forks::{ForkReservation, ForkSource};
mod history;
pub(crate) mod mail;
mod prompts;
pub(crate) use history::HistoryFilters;

type ApiResult<T> = Result<T, HostError>;

pub(crate) fn digest(input: impl AsRef<[u8]>) -> String {
    hex::encode(Sha256::digest(input))
}

pub(crate) fn random_id() -> String {
    Uuid::new_v4().to_string()
}

fn encode<T: Serialize + ?Sized>(value: &T) -> Result<String> {
    Ok(serde_json::to_string(value)?)
}

fn decode<T: DeserializeOwned>(value: String) -> Result<T> {
    Ok(serde_json::from_str(&value)?)
}

pub(crate) struct Store {
    connection: Mutex<Connection>,
    changed: tokio::sync::watch::Sender<u64>,
    #[cfg(any(target_os = "macos", windows))]
    publisher: Option<crate::notifications::Publisher>,
    assets: PathBuf,
}

pub(crate) struct ChatDirectory {
    pub(crate) provider: String,
    pub(crate) directory: PathBuf,
    pub(crate) resume: Option<String>,
    pub(crate) model: Option<String>,
    pub(crate) mode: Option<String>,
}

impl Store {
    pub(crate) fn state_dir(&self) -> &Path {
        self.assets.parent().unwrap_or(Path::new("."))
    }

    pub(crate) fn open(path: &Path) -> Result<Self> {
        // SQLite's journal-mode transition must acquire an exclusive lock and
        // can return SQLITE_BUSY immediately if two fresh connections attempt
        // it together, even with a busy timeout. Serialize only open/migration
        // across processes; normal WAL readers and writers use SQLite locks.
        let mut lock_path = path.as_os_str().to_os_string();
        lock_path.push(".open.lock");
        let opener = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(lock_path)?;
        fs2::FileExt::lock_exclusive(&opener).context("lock database initialization")?;
        let mut db = Connection::open(path)?;
        db.busy_timeout(std::time::Duration::from_secs(10))?;
        db.execute_batch(
            "PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;",
        )?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let version: u32 = tx.query_one("PRAGMA user_version", [], |row| row.get(0))?;
        match version {
            0 => {
                tx.execute_batch(include_str!("schema.sql"))?;
            }
            1..=4 => {}
            version => anyhow::bail!("unsupported database schema {version}"),
        }
        if version < 2 {
            tx.execute_batch(
                "CREATE TABLE capabilities(
                    provider TEXT PRIMARY KEY, models TEXT NOT NULL, modes TEXT NOT NULL
                ); PRAGMA user_version=2;",
            )?;
        }
        if version < 3 {
            tx.execute_batch(
                "ALTER TABLE chats RENAME COLUMN options TO pending_decision;
                 UPDATE chats SET pending_decision = CASE
                     WHEN json_extract(status, '$.kind') = 'waiting' THEN (
                         SELECT json_extract(body, '$.decision') FROM events
                         WHERE chat = chats.id AND json_extract(body, '$.type') = 'decision_requested'
                         ORDER BY seq DESC LIMIT 1
                     ) END;
                 PRAGMA user_version=3;",
            )?;
        }
        if version < 4 {
            tx.execute_batch(include_str!("history.sql"))?;
            history::backfill(&tx)?;
        }
        tx.execute_batch(include_str!("store/mail.sql"))?;
        tx.execute_batch(include_str!("store/queue.sql"))?;
        tx.execute_batch("CREATE TABLE IF NOT EXISTS usage_revision(provider TEXT PRIMARY KEY, revision INTEGER NOT NULL)")?;
        tx.commit()?;
        Ok(Self {
            connection: Mutex::new(db),
            changed: tokio::sync::watch::channel(0).0,
            #[cfg(any(target_os = "macos", windows))]
            publisher: None,
            assets: path.with_file_name("attachments"),
        })
    }

    fn read<T>(&self, op: impl FnOnce(&Connection) -> ApiResult<T>) -> ApiResult<T> {
        let db = self
            .connection
            .lock()
            .map_err(|_| anyhow::anyhow!("database lock poisoned"))?;
        op(&db)
    }

    pub(crate) fn subscribe(&self) -> tokio::sync::watch::Receiver<u64> {
        self.changed.subscribe()
    }

    #[cfg(any(target_os = "macos", windows))]
    pub(crate) fn open_worker(path: &Path) -> Result<Self> {
        let mut store = Self::open(path)?;
        store.publisher = Some(crate::notifications::Publisher::new(
            path.parent().context("missing worker state directory")?,
        )?);
        Ok(store)
    }

    #[cfg(any(target_os = "macos", windows))]
    pub(crate) fn listen_for_workers(
        &self,
        state: &Path,
    ) -> Result<crate::notifications::Listener> {
        crate::notifications::Listener::start(state, self.changed.clone())
    }

    fn write<T>(&self, op: impl FnOnce(&Transaction<'_>) -> ApiResult<T>) -> ApiResult<T> {
        let mut db = self
            .connection
            .lock()
            .map_err(|_| anyhow::anyhow!("database lock poisoned"))?;
        // Reserve the writer before deriving the next per-chat sequence or
        // checking a command ID. A deferred transaction cannot reliably upgrade
        // a stale WAL snapshot when another worker has committed a write.
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let result = op(&tx)?;
        tx.commit()?;
        drop(db);
        #[cfg(any(target_os = "macos", windows))]
        if let Some(publisher) = &self.publisher {
            publisher.committed();
        }
        self.changed
            .send_modify(|generation| *generation = generation.wrapping_add(1));
        Ok(result)
    }

    pub(crate) fn register_project(&self, path: &Path) -> ApiResult<ProjectInfo> {
        let path = path.to_str().context("project path is not valid UTF-8")?;
        let id = digest(path);
        let name = Path::new(path)
            .file_name()
            .and_then(|name| name.to_str())
            .context("invalid project name")?
            .to_owned();
        self.write(|db| {
            db.execute(
                "INSERT INTO projects(id,name,path) VALUES(?1,?2,?3) ON CONFLICT(id) DO
                        NOTHING",
                params![id, name, path],
            )?;
            Ok(ProjectInfo { id, name })
        })
    }

    pub(crate) fn projects(&self) -> ApiResult<Vec<ProjectInfo>> {
        self.read(|db| {
            let mut stmt = db.prepare(
                "SELECT id,name FROM projects WHERE id NOT LIKE 'scratch:%' ORDER BY name,id",
            )?;
            Ok(stmt
                .query_map([], |r| {
                    Ok(ProjectInfo {
                        id: r.get(0)?,
                        name: r.get(1)?,
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?)
        })
    }

    pub(crate) fn project_path(&self, id: &str) -> ApiResult<PathBuf> {
        self.read(|db| {
            db.query_row("SELECT path FROM projects WHERE id=?1", [id], |r| {
                r.get::<_, String>(0)
            })
            .optional()?
            .map(PathBuf::from)
            .ok_or_else(|| HostError::not_found("unknown project"))
        })
    }

    pub(crate) fn register_token(&self, token: &str, name: &str) -> ApiResult<()> {
        self.write(|db| {
            db.execute(
                "INSERT INTO devices(token_hash,name) VALUES(?1,?2)",
                params![digest(token), name],
            )?;
            Ok(())
        })
    }

    pub(crate) fn authorized(&self, token: &str) -> ApiResult<bool> {
        self.read(|db| {
            Ok(db.query_one(
                "SELECT EXISTS(SELECT 1 FROM devices WHERE token_hash=?1)",
                [digest(token)],
                |r| r.get(0),
            )?)
        })
    }

    /// Reserve a stable id before the external git operation; retry can safely finish it.
    pub(crate) fn reserve_chat(
        &self,
        request: &CreateChat,
        provider_available: bool,
    ) -> ApiResult<(ChatId, bool)> {
        self.reserve_workspace(request, provider_available, None)
    }

    pub(crate) fn reserve_workspace(
        &self,
        request: &CreateChat,
        provider_available: bool,
        scratch_folder: Option<&Path>,
    ) -> ApiResult<(ChatId, bool)> {
        self.write(|db| {
            let body = encode(request)?;
            let match_by_id = db
                .query_row(
                    "SELECT id,request,ready FROM chats WHERE creation_id=?1",
                    [&request.command_id.0],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get(2)?,
                        ))
                    },
                )
                .optional()?;
            if let Some((id, original, ready)) = match_by_id {
                if original != body {
                    return Err(HostError::conflict(
                        "creation ID already used with different input",
                    ));
                }
                return Ok((ChatId(id), ready));
            }
            if !provider_available {
                return Err(HostError::unavailable(
                    "provider is not installed on this host",
                ));
            }
            let (models, modes) = read_options(db, &request.provider_id)?;
            let unknown_model = request
                .model
                .as_ref()
                .is_some_and(|model| !models.contains(model));
            let unknown_mode = request
                .mode
                .as_ref()
                .is_some_and(|mode| !modes.contains(mode));
            if unknown_model || unknown_mode {
                return Err(HostError::invalid(
                    "the provider has not advertised the selected model or mode",
                ));
            }
            if let Some(folder) = scratch_folder {
                let path = folder.to_str().context("scratch path is not valid UTF-8")?;
                db.execute(
                    "INSERT INTO projects(id,name,path) VALUES(?1,'Scratch chat',?2)",
                    params![request.project_id, path],
                )?;
            }
            let id = random_id();
            let initial_status = encode(&TurnStatus::Idle)?;
            db.execute(
                "INSERT INTO chats (id, creation_id, request, project, provider, title, status)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    id,
                    request.command_id.0,
                    body,
                    request.project_id,
                    request.provider_id,
                    request.title,
                    initial_status
                ],
            )?;
            Ok((ChatId(id), false))
        })
    }

    pub(crate) fn finish_chat(&self, id: &ChatId, path: &Path) -> ApiResult<()> {
        self.write(|db| {
            let path = path.to_str().context("worktree path is not valid UTF-8")?;
            db.execute(
                "UPDATE chats SET ready=1,directory=?2 WHERE id=?1",
                params![id.0, path],
            )?;
            Ok(())
        })
    }

    pub(crate) fn chat(&self, id: &ChatId) -> ApiResult<ChatSummary> {
        self.read(|db| read_chat(db, id))
    }

    pub(crate) fn archived(&self, chat: &ChatId) -> ApiResult<bool> {
        self.read(|db| {
            db.query_row(
                "SELECT archived FROM chats WHERE id=?1 AND ready=1",
                [&chat.0],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| HostError::not_found("unknown chat"))
        })
    }

    pub(crate) fn has_queue(&self, chat: &ChatId) -> ApiResult<bool> {
        self.read(|db| {
            Ok(db.query_one(
                "SELECT json_array_length(queue)>0 FROM chats WHERE id=?1",
                [&chat.0],
                |r| r.get(0),
            )?)
        })
    }

    pub(crate) fn check_stop_target(&self, chat: &ChatId, turn: &TurnId) -> ApiResult<()> {
        self.read(|db| check_stop_target(db, &read_chat(db, chat)?, turn))
    }
    #[cfg(any(target_os = "macos", windows))]
    pub(crate) fn has_operations(&self, chat: &ChatId) -> ApiResult<bool> {
        self.read(|db| {
            Ok(db.query_one(
                "SELECT EXISTS(SELECT 1 FROM operations WHERE chat=?1)",
                [&chat.0],
                |r| r.get(0),
            )?)
        })
    }

    pub(crate) fn chats(&self) -> ApiResult<Vec<ChatSummary>> {
        self.read(|db| {
            let mut stmt = db.prepare("SELECT id FROM chats WHERE ready=1 ORDER BY rowid DESC")?;
            let ids = stmt
                .query_map([], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            ids.into_iter()
                .map(|id| read_chat(db, &ChatId(id)))
                .collect()
        })
    }

    pub(crate) fn directory(&self, id: &ChatId) -> ApiResult<ChatDirectory> {
        self.read(|db| {
            let (request, directory, resume) = db
                .query_row(
                    "SELECT request,directory,resume FROM chats WHERE id=?1 AND ready=1",
                    [&id.0],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get(2)?)),
                )
                .optional()?
                .ok_or_else(|| HostError::not_found("unknown chat"))?;
            let request: CreateChat = decode(request)?;
            Ok(ChatDirectory {
                provider: request.provider_id,
                directory: directory.into(),
                resume,
                model: request.model,
                mode: request.mode,
            })
        })
    }

    pub(crate) fn options(&self, provider: &str) -> ApiResult<(Vec<String>, Vec<String>)> {
        self.read(|db| read_options(db, provider))
    }

    pub(crate) fn save_options(
        &self,
        provider: &str,
        models: &[String],
        modes: &[String],
    ) -> ApiResult<()> {
        let model_ids = encode(models)?;
        let mode_ids = encode(modes)?;
        self.write(|db| {
            db.execute(
                "INSERT INTO capabilities (provider, models, modes)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT (provider) DO UPDATE
                 SET models = excluded.models, modes = excluded.modes",
                params![provider, model_ids, mode_ids],
            )?;
            Ok(())
        })
    }

    pub(crate) fn set_resume(&self, id: &ChatId, resume: &str) -> ApiResult<()> {
        self.write(|db| {
            db.execute(
                "UPDATE chats SET resume=?2 WHERE id=?1",
                params![id.0, resume],
            )?;
            Ok(())
        })
    }

    pub(crate) fn invalidate_usage(&self, provider: &str) -> ApiResult<()> {
        self.write(|db| {
            db.execute(
                "INSERT INTO usage_revision(provider, revision) VALUES (?1, 1)
                        ON CONFLICT(provider) DO UPDATE SET revision = revision + 1",
                [provider],
            )?;
            Ok(())
        })
    }

    pub(crate) fn usage_revision(&self, chat: &ChatId) -> ApiResult<u64> {
        self.read(|db| Ok(wire_sequence(db.query_one(
            "SELECT COALESCE(u.revision,0) FROM chats c LEFT JOIN usage_revision u ON c.provider=u.provider WHERE c.id=?1",
            [&chat.0], |r| r.get(0))?)?))
    }

    pub(crate) fn events(&self, id: &ChatId, after: u64) -> ApiResult<Vec<RecordedEvent>> {
        self.read(|db| {
            read_chat(db, id)?;
            let mut stmt = db.prepare(
                "SELECT seq, body FROM events WHERE chat = ?1 AND seq > ?2 ORDER BY seq
                        LIMIT ?3",
            )?;
            let after =
                i64::try_from(after).map_err(|_| HostError::invalid("invalid replay cursor"))?;
            let limit = i64::try_from(EVENT_PAGE_SIZE)
                .context("event page size exceeds SQLite integer range")?;
            let rows = stmt.query_map(params![id.0, after, limit], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
            })?;
            rows.map(|row| {
                let (sequence, body) = row?;
                Ok(RecordedEvent {
                    sequence: wire_sequence(sequence)?,
                    event: decode(body)?,
                })
            })
            .collect()
        })
    }

    /// True only on first acceptance. Commit input, user-visible events, and the
    /// deduplication receipt together, before allowing a provider side effect.
    pub(crate) fn accept(
        &self,
        chat: &ChatId,
        command: &ChatCommand,
    ) -> ApiResult<(CommandReceipt, bool)> {
        self.write(|db| {
            let summary = read_chat(db, chat)?;
            let body = encode(command)?;
            if let Some(receipt) = accepted_receipt(db, chat, command, &body)? {
                return Ok((receipt, false));
            }
            if matches!(
                command.action,
                Action::Send { .. } | Action::Submit { .. } | Action::Enqueue { .. } | Action::Steer { .. }
            ) {
                let directory: String =
                    db.query_one("SELECT directory FROM chats WHERE id=?1", [&chat.0], |row| {
                        row.get(0)
                    })?;
                if !Path::new(&directory).is_dir() {
                    return Err(HostError::conflict(
                        "The working folder is unavailable. Restore it before sending another message.",
                    ));
                }
            }
            let sequence = append_command_events(db, &summary, command)?;
            db.execute(
                "INSERT INTO commands (chat, id, body, seq) VALUES (?1, ?2, ?3, ?4)",
                params![chat.0, command.id.0, body, sequence],
            )?;
            let receipt = CommandReceipt {
                id: command.id.clone(),
                sequence: wire_sequence(sequence)?,
            };
            Ok((receipt, true))
        })
    }

    #[cfg(any(target_os = "macos", windows))]
    pub(crate) fn receipt(
        &self,
        chat: &ChatId,
        command: &ChatCommand,
    ) -> ApiResult<Option<CommandReceipt>> {
        self.read(|db| accepted_receipt(db, chat, command, &encode(command)?))
    }

    pub(crate) fn record(&self, chat: &ChatId, event: &ChatEvent) -> ApiResult<()> {
        self.write(|db| {
            append(db, chat, event)?;
            Ok(())
        })
    }

    pub(crate) fn acknowledge_recovery(&self, chat: &ChatId, sequence: u64) -> ApiResult<()> {
        let position =
            i64::try_from(sequence).map_err(|_| HostError::invalid("Invalid recovery sequence"))?;
        self.write(|db| {
            let summary = read_chat(db, chat)?;
            let prior: bool = db.query_one(
                "SELECT EXISTS(SELECT 1 FROM events WHERE chat=?1 AND json_extract(body,'$.resolved_recovery')=?2)",
                params![chat.0,position], |r| r.get(0))?;
            if prior { return Ok(()); }
            let latest: Option<i64> = db.query_one(
                "SELECT max(seq) FROM events WHERE chat=?1 AND json_extract(body,'$.type') IN ('delivery_unconfirmed','interrupted')",
                [&chat.0], |r| r.get(0))?;
            if latest != Some(position) || !matches!(summary.status, TurnStatus::Unconfirmed{..} | TurnStatus::Interrupted{..}) {
                return Err(HostError::conflict("This recovery request is no longer current"));
            }
            append(db, chat, &ChatEvent::Notice {
                text: "Recovery reviewed. Ready for new work.".into(),
                resolved_recovery: Some(sequence),
            })?;
            Ok(())
        })
    }

    #[cfg(any(test, not(any(target_os = "macos", windows))))]
    pub(crate) fn recover(&self) -> ApiResult<()> {
        for chat in self.chats()? {
            self.recover_chat(&chat.id)?;
        }
        Ok(())
    }

    pub(crate) fn recover_chat(&self, chat: &ChatId) -> ApiResult<()> {
        self.write(|db| {
            let current = read_chat(db, chat)?;
            let compaction = prompts::compacting(db, chat)?;
            // Completion of the foreground turn does not prove that the
            // provider finished its background processes. Preserve their
            // descriptions and last output while withdrawing unusable actions.
            const UNFINISHED:&str=concat!("SELECT body FROM (",include_str!("store/unfinished_activities.sql"),") WHERE chat=?1");
            let mut query=db.prepare(UNFINISHED)?;
            let rows=query.query_map([&chat.0],|r|r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
            let lost_background=!rows.is_empty();
            for body in rows {
                let ChatEvent::Activity{mut item}=decode(body)? else{return Err(anyhow::anyhow!("invalid stored provider activity").into())};
                item.status="unconfirmed".into();
                item.actions.clear();
                append(db,chat,&ChatEvent::Activity{item})?;
            }
            mail::lost_steers(db,chat,"Worker restarted before confirming steering")?;
            let operations = db.execute("DELETE FROM operations WHERE chat=?1", [&chat.0])?;
            if operations > 0 {
                let event = ChatEvent::ControlFailed {
                    reason: "The session stopped before the provider confirmed the operation.".into(),
                };
                append(db, chat, &event)?;
            }
            if active(&current.status) || compaction || lost_background {
                let event = ChatEvent::DeliveryUnconfirmed {
                    reason: "The session stopped before the provider confirmed delivery. Check the workspace before resending. Queued follow-ups are paused.".into(),
                };
                append(db, chat, &event)?;
            }
            Ok(())
        })
    }

    #[cfg(any(target_os = "macos", windows))]
    pub(crate) fn can_retire(&self, chat: &ChatId) -> ApiResult<bool> {
        const SQL: &str = concat!(
            "WITH unfinished AS (",
            include_str!("store/unfinished_activities.sql"),
            "), busy AS (",
            include_str!("store/busy_workers.sql"),
            ") ",
            include_str!("store/can_retire.sql")
        );
        self.read(|db| {
            db.query_row(SQL, [&chat.0], |r| r.get(0))
                .optional()?
                .ok_or_else(|| HostError::not_found("unknown chat"))
        })
    }
    #[cfg(any(target_os = "macos", windows))]
    pub(crate) fn busy_chats(&self) -> ApiResult<Vec<ChatId>> {
        const SQL: &str = concat!(
            "WITH unfinished AS (",
            include_str!("store/unfinished_activities.sql"),
            ") ",
            include_str!("store/busy_workers.sql")
        );
        self.read(|db| {
            Ok(db
                .prepare(SQL)?
                .query_map([], |r| Ok(ChatId(r.get(0)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?)
        })
    }
    #[cfg(any(target_os = "macos", windows))]
    pub(crate) fn chat_ready(&self, id: &ChatId) -> ApiResult<Option<bool>> {
        self.read(|db| {
            Ok(db
                .query_row("SELECT ready FROM chats WHERE id=?1", [&id.0], |r| r.get(0))
                .optional()?)
        })
    }
}

pub(crate) fn active(status: &TurnStatus) -> bool {
    matches!(status, TurnStatus::Running | TurnStatus::Waiting { .. })
}

fn read_options(db: &Connection, provider: &str) -> ApiResult<(Vec<String>, Vec<String>)> {
    let row = db
        .query_row(
            "SELECT models,modes FROM capabilities WHERE provider=?1",
            [provider],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()?;
    match row {
        Some((models, modes)) => Ok((decode(models)?, decode(modes)?)),
        None => Ok((Vec::new(), Vec::new())),
    }
}

fn read_chat(db: &Connection, id: &ChatId) -> ApiResult<ChatSummary> {
    let (title, project_id, provider_id, status) = db
        .query_row(
            "SELECT title,project,provider,status FROM chats WHERE id=?1 AND ready=1",
            [&id.0],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get::<_, String>(3)?)),
        )
        .optional()?
        .ok_or_else(|| HostError::not_found("unknown chat"))?;
    Ok(ChatSummary {
        id: id.clone(),
        title,
        project_id,
        provider_id,
        status: decode(status)?,
    })
}

fn wire_sequence(seq: i64) -> Result<u64> {
    u64::try_from(seq).context("negative sequence in event storage")
}

fn accepted_receipt(
    db: &Connection,
    chat: &ChatId,
    command: &ChatCommand,
    body: &str,
) -> ApiResult<Option<CommandReceipt>> {
    let prior: Option<(i64, String)> = db
        .query_row(
            "SELECT seq, body FROM commands WHERE chat = ?1 AND id = ?2",
            params![chat.0, command.id.0],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let Some((sequence, previous_body)) = prior else {
        return Ok(None);
    };
    if previous_body != body {
        return Err(HostError::conflict(
            "command ID already used with different input",
        ));
    }
    Ok(Some(CommandReceipt {
        id: command.id.clone(),
        sequence: wire_sequence(sequence)?,
    }))
}

fn current_decision(
    db: &Transaction<'_>,
    chat: &ChatSummary,
    decision_id: &DecisionId,
) -> ApiResult<PendingDecision> {
    if !matches!(&chat.status, TurnStatus::Waiting { decision_id: pending } if pending == decision_id)
    {
        return Err(HostError::conflict("decision is no longer pending"));
    }
    let stored = db.query_one(
        "SELECT pending_decision FROM chats WHERE id = ?1",
        [&chat.id.0],
        |row| row.get(0),
    )?;
    let decision: PendingDecision = decode(stored)?;
    if decision.id != *decision_id {
        return Err(anyhow::anyhow!("stored decision does not match chat status").into());
    }
    Ok(decision)
}

fn check_stop_target(db: &Connection, chat: &ChatSummary, turn: &TurnId) -> ApiResult<()> {
    let current: Option<String> = db
        .query_row(
            "SELECT json_extract(body,'$.turn_id') FROM events
             WHERE chat=?1 AND (
                 json_extract(body,'$.type') IN (
                     'turn_started','turn_finished','delivery_unconfirmed','interrupted'
                 ) OR json_extract(body,'$.resolved_recovery') IS NOT NULL
             ) ORDER BY seq DESC LIMIT 1",
            [&chat.id.0],
            |row| row.get(0),
        )
        .optional()?
        .flatten();
    if !active(&chat.status) || current.as_deref() != Some(&turn.0) {
        return Err(HostError::conflict("This turn has already ended"));
    }
    Ok(())
}

/// Validate an action against the committed chat state, then record the events
/// that the command receipt acknowledges. A send produces two ordered events.
fn append_command_events(
    db: &Transaction<'_>,
    chat: &ChatSummary,
    command: &ChatCommand,
) -> ApiResult<i64> {
    let starting = matches!(
        command.action,
        Action::Send { .. }
            | Action::Submit { .. }
            | Action::Control {
                control: agent_chat_protocol::ControlAction::Compact
            }
    );
    if starting && prompts::compacting(db, &chat.id)? {
        return Err(HostError::conflict(
            "context compaction is in progress; queue a follow-up",
        ));
    }
    if starting && matches!(chat.status, TurnStatus::Unconfirmed { .. }) {
        return Err(HostError::conflict(
            "Review the uncertain delivery before starting new work",
        ));
    }
    let event = match &command.action {
        Action::Send { text } => {
            if text.trim().is_empty() {
                return Err(HostError::invalid("message is empty"));
            }
            if active(&chat.status) {
                return Err(HostError::conflict("turn already active"));
            }
            let message = ChatEvent::UserMessage { text: text.clone() };
            append(db, &chat.id, &message)?;
            ChatEvent::TurnStarted {
                turn_id: TurnId(random_id()),
            }
        }
        Action::Stop => {
            if !active(&chat.status) {
                return Err(HostError::conflict("no turn to stop"));
            }
            ChatEvent::Notice {
                resolved_recovery: None,
                text: "Stop requested".into(),
            }
        }
        Action::StopTurn { turn_id } => {
            check_stop_target(db, chat, turn_id)?;
            if !prompts::queue_paused(db, &chat.id)? {
                let queue = prompts::queue(db, &chat.id)?;
                db.execute("UPDATE chats SET queue='[]' WHERE id=?1", [&chat.id.0])?;
                db.execute(
                    "INSERT INTO held_queues(chat,queue) VALUES(?1,?2)",
                    params![chat.id.0, encode(&queue)?],
                )?;
                append(
                    db,
                    &chat.id,
                    &ChatEvent::QueueChanged {
                        queue,
                        paused: true,
                    },
                )?;
            }
            ChatEvent::Notice {
                resolved_recovery: None,
                text: "Stop requested. Follow-ups are paused.".into(),
            }
        }
        Action::ResumeQueue => {
            if !prompts::queue_paused(db, &chat.id)? {
                return Err(HostError::conflict(
                    "The follow-up queue is already resumed",
                ));
            }
            let queue = prompts::queue(db, &chat.id)?;
            db.execute("DELETE FROM held_queues WHERE chat=?1", [&chat.id.0])?;
            ChatEvent::QueueChanged {
                queue,
                paused: false,
            }
        }
        Action::Answer {
            decision_id,
            option_id,
        } => {
            let decision = current_decision(db, chat, decision_id)?;
            if !decision
                .options
                .iter()
                .any(|option| &option.id == option_id)
            {
                return Err(HostError::invalid("unknown decision option"));
            }
            ChatEvent::DecisionAnswered {
                decision_id: decision_id.clone(),
                option_id: option_id.clone(),
            }
        }
        Action::Reply { decision_id, text } => {
            let decision = current_decision(db, chat, decision_id)?;
            decision
                .validate_reply(text)
                .map_err(|err| HostError::invalid(err.to_string()))?;
            ChatEvent::DecisionReplied {
                decision_id: decision_id.clone(),
                text: text.clone(),
            }
        }
        Action::Submit { parts } => {
            prompts::validate_parts(db, &chat.id, parts, false)?;
            if active(&chat.status) {
                return Err(HostError::conflict("turn already active"));
            }
            append(
                db,
                &chat.id,
                &ChatEvent::PromptSubmitted {
                    parts: parts.clone(),
                },
            )?;
            ChatEvent::TurnStarted {
                turn_id: TurnId(random_id()),
            }
        }
        Action::Enqueue { parts } => {
            if command.id.0.starts_with(mail::BATCH) {
                return Err(HostError::invalid("reserved queue identity"));
            }
            prompts::validate_parts(db, &chat.id, parts, false)?;
            let mut queue = prompts::queue(db, &chat.id)?;
            if queue.len() >= 64 {
                return Err(HostError::conflict("the follow-up queue is full"));
            }
            queue.push(agent_chat_protocol::QueuedPrompt {
                id: command.id.0.clone(),
                parts: parts.clone(),
            });
            prompts::queue_update(db, &chat.id, queue)?
        }
        Action::EditQueued { id, parts } => {
            if id.starts_with(mail::BATCH) {
                return Err(HostError::conflict(
                    "attributed agent messages cannot be edited",
                ));
            }
            prompts::validate_parts(db, &chat.id, parts, false)?;
            let mut queue = prompts::queue(db, &chat.id)?;
            let entry = queue
                .iter_mut()
                .find(|p| p.id == *id)
                .ok_or_else(|| HostError::conflict("the follow-up is no longer queued"))?;
            entry.parts = parts.clone();
            prompts::queue_update(db, &chat.id, queue)?
        }
        Action::RemoveQueued { id } => {
            let mut queue = prompts::queue(db, &chat.id)?;
            let index = queue
                .iter()
                .position(|p| p.id == *id)
                .ok_or_else(|| HostError::conflict("the follow-up is no longer queued"))?;
            queue.remove(index);
            if id.starts_with(mail::BATCH) {
                mail::cancel_batch(db, id, "Removed from the follow-up queue")?;
            }
            prompts::queue_update(db, &chat.id, queue)?
        }
        Action::Steer { turn_id, parts } => {
            prompts::validate_parts(db, &chat.id, parts, false)?;
            let current: Option<String> = db.query_one(
                "SELECT provider_turn FROM chats WHERE id=?1",
                [&chat.id.0],
                |r| r.get(0),
            )?;
            if !matches!(chat.status, TurnStatus::Running)
                || current.as_ref() != Some(turn_id)
                || !prompts::capabilities(db, &chat.id)?.steer
            {
                return Err(HostError::conflict("steering is unavailable for this turn"));
            }
            save_operation(db, chat, command)?;
            ChatEvent::Notice {
                resolved_recovery: None,
                text: "Steering requested".into(),
            }
        }
        Action::Control { control } => {
            if matches!(control, agent_chat_protocol::ControlAction::Compact)
                && active(&chat.status)
            {
                return Err(HostError::conflict(
                    "wait for the current turn before compacting context",
                ));
            }
            prompts::check_control(db, &chat.id, control)?;
            save_operation(db, chat, command)?;
            ChatEvent::Notice {
                resolved_recovery: None,
                text: "Provider operation requested".into(),
            }
        }
    };
    append(db, &chat.id, &event)
}

fn save_operation(
    db: &Transaction<'_>,
    chat: &ChatSummary,
    command: &ChatCommand,
) -> ApiResult<()> {
    db.execute(
        "INSERT INTO operations(chat,id,action) VALUES(?1,?2,?3)",
        params![chat.id.0, command.id.0, encode(&command.action)?],
    )?;
    Ok(())
}

fn append(db: &Transaction<'_>, chat: &ChatId, event: &ChatEvent) -> ApiResult<i64> {
    let seq = db.query_one(
        "SELECT COALESCE(MAX(seq),0)+1 FROM events WHERE chat=?1",
        [&chat.0],
        |r| r.get::<_, i64>(0),
    )?;
    let body = encode(event)?;
    db.execute(
        "INSERT INTO events (chat, seq, body) VALUES (?1, ?2, ?3)",
        params![chat.0, seq, body],
    )?;
    history::index_event(db, chat, seq, event)?;
    mail::finish_batch(db, chat, event)?;
    match event {
        ChatEvent::Capabilities { capabilities } => {
            db.execute(
                "UPDATE chats SET session_caps=?2 WHERE id=?1",
                params![chat.0, encode(capabilities)?],
            )?;
        }
        ChatEvent::ProviderTurn { id } => {
            db.execute(
                "UPDATE chats SET provider_turn=?2 WHERE id=?1",
                params![chat.0, id],
            )?;
        }
        ChatEvent::TurnStarted { .. } => {
            db.execute("UPDATE chats SET provider_turn=NULL WHERE id=?1", [&chat.0])?;
        }
        ChatEvent::QueueChanged { queue, paused } => {
            let sql = if *paused {
                "UPDATE held_queues SET queue=?2 WHERE chat=?1"
            } else {
                "UPDATE chats SET queue=?2 WHERE id=?1"
            };
            db.execute(sql, params![chat.0, encode(queue)?])?;
        }
        _ => {}
    }
    let status = match event {
        ChatEvent::TurnStarted { .. }
        | ChatEvent::DecisionAnswered { .. }
        | ChatEvent::DecisionReplied { .. }
        | ChatEvent::DecisionWithdrawn { .. } => Some(TurnStatus::Running),
        ChatEvent::DecisionRequested { decision } => Some(TurnStatus::Waiting {
            decision_id: decision.id.clone(),
        }),
        ChatEvent::TurnFinished
        | ChatEvent::Notice {
            resolved_recovery: Some(_),
            ..
        } => Some(TurnStatus::Idle),
        ChatEvent::Interrupted { reason } => Some(TurnStatus::Interrupted {
            reason: reason.clone(),
        }),
        ChatEvent::DeliveryUnconfirmed { reason } => Some(TurnStatus::Unconfirmed {
            reason: reason.clone(),
        }),
        _ => None,
    };
    if let Some(status) = status {
        let pending = match event {
            ChatEvent::DecisionRequested { decision } => Some(encode(decision)?),
            _ => None,
        };
        let status = encode(&status)?;
        db.execute(
            "UPDATE chats SET status = ?2, pending_decision = ?3 WHERE id = ?1",
            params![chat.0, status, pending],
        )?;
    }
    Ok(seq)
}
