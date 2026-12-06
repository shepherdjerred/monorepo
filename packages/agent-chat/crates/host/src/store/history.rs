use super::*;
use agent_chat_protocol::{ChatPatch, Draft, HistoryEntry};
use serde::Deserialize;

#[derive(Default, Deserialize)]
pub(crate) struct HistoryFilters {
    #[serde(default)]
    q: String,
    project_id: Option<String>,
    provider_id: Option<String>,
    archived: Option<bool>,
    pinned: Option<bool>,
    unread: Option<bool>,
    status: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
    before_pinned: Option<bool>,
    before_updated: Option<i64>,
    before_id: Option<String>,
}

pub(super) fn backfill(db: &Transaction<'_>) -> ApiResult<()> {
    let mut stmt = db.prepare("SELECT chat, seq, body FROM events ORDER BY chat,seq")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        index_event(db, &ChatId(row.get(0)?), row.get(1)?, &decode(row.get(2)?)?)?;
    }
    Ok(())
}

fn flush_text(db: &Transaction<'_>, chat: &ChatId, before: i64) -> ApiResult<()> {
    db.execute(
        "INSERT INTO history_search(chat,text,seq)
         SELECT b.chat,group_concat(json_extract(e.body,'$.text'),'' ORDER BY e.seq),b.seq
         FROM search_buffer b JOIN events e ON e.chat=b.chat AND e.seq>=b.seq AND e.seq<?2
         WHERE b.chat=?1 AND json_extract(e.body,'$.type')='assistant_delta'
         GROUP BY b.chat,b.seq",
        params![chat.0, before],
    )?;
    db.execute("DELETE FROM search_buffer WHERE chat=?1", [&chat.0])?;
    Ok(())
}

pub(super) fn index_event(
    db: &Transaction<'_>,
    chat: &ChatId,
    seq: i64,
    event: &ChatEvent,
) -> ApiResult<()> {
    db.execute(
        "UPDATE chats SET updated_at=unixepoch(),latest=?2 WHERE id=?1",
        params![chat.0, seq],
    )?;
    match event {
        ChatEvent::Capabilities { .. }
        | ChatEvent::Context { .. }
        | ChatEvent::QueueChanged { .. }
        | ChatEvent::ProviderTurn { .. } => return Ok(()),
        ChatEvent::Activity { item } => {
            let first=db.execute(
                "INSERT OR IGNORE INTO search_activity(chat,id,first_seq,latest) VALUES(?1,?2,?3,?3)",
                params![chat.0,item.id,seq],
            )?!=0;
            if first {
                flush_text(db, chat, seq)?;
            }
            // A streaming item retains only a pointer to its most recent immutable
            // event. Tokenize its full accumulated body once when it finishes.
            db.execute("DELETE FROM history_search WHERE rowid=(SELECT indexed FROM search_activity WHERE chat=?1 AND id=?2)",params![chat.0,item.id])?;
            db.execute(
                "UPDATE search_activity SET latest=?3,indexed=NULL WHERE chat=?1 AND id=?2",
                params![chat.0, item.id, seq],
            )?;
            if matches!(
                item.status.as_str(),
                "completed" | "failed" | "cancelled" | "canceled" | "succeeded"
            ) {
                index_activities(db, chat, Some(&item.id))?;
            }
            return Ok(());
        }
        ChatEvent::TurnFinished
        | ChatEvent::DeliveryUnconfirmed { .. }
        | ChatEvent::Interrupted { .. } => index_activities(db, chat, None)?,
        _ => {}
    }
    // Index a logical assistant message, including words split across streamed chunks.
    if let ChatEvent::AssistantDelta { text } = event {
        let first = db.execute(
            "INSERT OR IGNORE INTO search_buffer(chat,seq) VALUES(?1,?2)",
            params![chat.0, seq],
        )? != 0;
        db.execute(
            "UPDATE chats SET snippet=substr((CASE WHEN ?2 THEN '' ELSE snippet END) || ?3,1,240) WHERE id=?1",
            params![chat.0, first, text],
        )?;
        return Ok(());
    }
    flush_text(db, chat, seq)?;
    let text = match event {
        ChatEvent::UserMessage { text }
        | ChatEvent::ToolActivity { text }
        | ChatEvent::Notice { text, .. } => text.clone(),
        ChatEvent::PromptSubmitted { parts } => super::prompts::prompt_text(parts),
        ChatEvent::DecisionRequested { decision } => decision.prompt.clone(),
        ChatEvent::DecisionReplied { text, .. } => text.clone(),
        ChatEvent::ControlFailed { reason } => reason.clone(),
        ChatEvent::Interrupted { reason } | ChatEvent::DeliveryUnconfirmed { reason } => {
            reason.clone()
        }
        _ => String::new(),
    };
    if !text.is_empty() {
        db.execute(
            "INSERT INTO history_search(chat,text,seq) VALUES(?1,?2,?3)",
            params![chat.0, text, seq],
        )?;
        db.execute(
            "UPDATE chats SET snippet=substr(?2,1,240) WHERE id=?1",
            params![chat.0, text],
        )?;
    }
    Ok(())
}

fn index_activities(db: &Transaction<'_>, chat: &ChatId, id: Option<&str>) -> ApiResult<()> {
    let mut stmt=db.prepare("SELECT a.id,a.first_seq,json_extract(e.body,'$.item.title') || ' ' || json_extract(e.body,'$.item.body')
        FROM search_activity a JOIN events e ON e.chat=a.chat AND e.seq=a.latest
        WHERE a.chat=?1 AND a.indexed IS NULL AND (?2 IS NULL OR a.id=?2)")?;
    let mut rows = stmt.query(params![chat.0, id])?;
    while let Some(row) = rows.next()? {
        let key: String = row.get(0)?;
        let first: i64 = row.get(1)?;
        let text: String = row.get(2)?;
        db.execute(
            "INSERT INTO history_search(chat,text,seq) VALUES(?1,?2,?3)",
            params![chat.0, text, first],
        )?;
        let rowid = db.last_insert_rowid();
        db.execute(
            "UPDATE search_activity SET indexed=?3 WHERE chat=?1 AND id=?2",
            params![chat.0, key, rowid],
        )?;
    }
    Ok(())
}

impl Store {
    pub(crate) fn history(
        &self,
        device: &str,
        filters: &HistoryFilters,
    ) -> ApiResult<Vec<HistoryEntry>> {
        if filters.q.len() > 2048 {
            return Err(HostError::invalid("search text is too long"));
        }
        let terms = filters
            .q
            .split_whitespace()
            .map(|word| format!("\"{}\"*", word.replace('"', "\"\"")))
            .collect::<Vec<_>>()
            .join(" AND ");
        let cursor_complete = filters.before_pinned.is_some()
            && filters.before_updated.is_some()
            && filters.before_id.is_some();
        if !cursor_complete
            && (filters.before_pinned.is_some()
                || filters.before_updated.is_some()
                || filters.before_id.is_some())
        {
            return Err(HostError::invalid("provide the complete history cursor"));
        }
        let searching = !terms.is_empty();
        // Ordinary sidebar refreshes read only the indexed chat projection plus
        // one per-device read marker. Only a full-text search joins the FTS table.
        let hits = if searching {
            "WITH open_messages AS (
                 SELECT b.chat,b.seq,group_concat(json_extract(e.body,'$.text'),'' ORDER BY e.seq) AS text
                 FROM search_buffer b JOIN events e ON e.chat=b.chat AND e.seq>=b.seq
                 WHERE json_extract(e.body,'$.type')='assistant_delta' GROUP BY b.chat,b.seq
             ), matches AS (
                 SELECT chat,snippet(history_search,1,'','','…',18) AS excerpt,CAST(seq AS INTEGER) AS seq
                 FROM history_search WHERE history_search MATCH ?1
                 UNION ALL SELECT chat,substr(text,1,240),seq FROM open_messages
                 WHERE instr(lower(text),lower(?2))>0
                 UNION ALL SELECT a.chat,substr(json_extract(e.body,'$.item.title') || ' ' || json_extract(e.body,'$.item.body'),1,240),a.first_seq
                 FROM search_activity a JOIN events e ON e.chat=a.chat AND e.seq=a.latest
                 WHERE a.indexed IS NULL AND instr(lower(json_extract(e.body,'$.item.title') || ' ' || json_extract(e.body,'$.item.body')),lower(?2))>0
             ), hits AS (
                 SELECT chat,excerpt,seq,row_number() OVER(PARTITION BY chat ORDER BY seq DESC) AS n FROM matches
             )"
        } else {
            ""
        };
        let (excerpt, sequence, join) = if searching {
            ("h.excerpt", "h.seq", "JOIN hits h ON h.chat=c.id AND h.n=1")
        } else {
            ("c.snippet", "c.latest", "")
        };
        // All interpolated expressions are fixed fragments above. User input
        // is bound, including the separately quoted MATCH expression.
        let sql = format!(
            "{hits} SELECT c.id,c.title,c.project,c.provider,c.status,c.pinned,c.archived,
                    c.updated_at,{excerpt},{sequence},c.latest>coalesce(r.seq,0)
             FROM chats c {join}
             LEFT JOIN read_positions r ON r.chat=c.id AND r.device=?3
             WHERE c.ready=1
               AND (?4 IS NULL OR c.project=?4) AND (?5 IS NULL OR c.provider=?5)
               AND (?6 IS NULL OR c.archived=?6) AND (?7 IS NULL OR c.pinned=?7)
               AND (?8 IS NULL OR json_extract(c.status,'$.kind')=?8)
               AND (?9 IS NULL OR (c.latest>coalesce(r.seq,0))=?9)
               AND (?12 IS NULL OR (c.pinned,c.updated_at,c.id)<(?12,?13,?14))
             ORDER BY c.pinned DESC,c.updated_at DESC,c.id DESC LIMIT ?10 OFFSET ?11"
        );
        self.read(|db| {
            let mut stmt = db.prepare_cached(&sql)?;
            let mut rows = stmt.query(params![
                terms,
                filters.q.trim(),
                device,
                filters.project_id,
                filters.provider_id,
                filters.archived,
                filters.pinned,
                filters.status,
                filters.unread,
                filters.limit.unwrap_or(100).clamp(1, 500),
                filters.offset.unwrap_or(0),
                filters.before_pinned,
                filters.before_updated,
                filters.before_id,
            ])?;
            let mut entries = Vec::new();
            while let Some(row) = rows.next()? {
                let chat = ChatSummary {
                    id: ChatId(row.get(0)?),
                    title: row.get(1)?,
                    project_id: row.get(2)?,
                    provider_id: row.get(3)?,
                    status: decode(row.get(4)?)?,
                };
                entries.push(HistoryEntry {
                    chat,
                    pinned: row.get(5)?,
                    archived: row.get(6)?,
                    updated_at: row.get(7)?,
                    snippet: row.get(8)?,
                    sequence: wire_sequence(row.get(9)?)?,
                    unread: row.get(10)?,
                });
            }
            Ok(entries)
        })
    }

    pub(crate) fn edit_chat(&self, chat: &ChatId, patch: &ChatPatch) -> ApiResult<ChatSummary> {
        if patch
            .title
            .as_ref()
            .is_some_and(|s| s.trim().is_empty() || s.len() > 500)
        {
            return Err(HostError::invalid("provide a short nonempty title"));
        }
        self.write(|db| {
            read_chat(db, chat)?;
            if patch.archived == Some(true) {
                super::mail::cancel_chat_batches(db,chat,"Target chat was archived")?;
            }
            db.execute(
                "UPDATE chats SET
                    title=coalesce(?2,title),pinned=coalesce(?3,pinned),archived=coalesce(?4,archived),updated_at=unixepoch()
                    WHERE id=?1",
                params![chat.0, patch.title, patch.pinned, patch.archived],
            )?;
            read_chat(db, chat)
        })
    }

    pub(crate) fn delete_chat(&self, chat: &ChatId) -> ApiResult<()> {
        self.write(|db| {
            let current = read_chat(db, chat)?;
            if active(&current.status) {
                return Err(HostError::conflict(
                    "stop the active turn before deleting this chat",
                ));
            }
            if db.query_one(
                "SELECT EXISTS(SELECT 1 FROM operations WHERE chat=?1)",
                [&chat.0],
                |r| r.get::<_, bool>(0),
            )? {
                return Err(HostError::conflict(
                    "wait for the active provider operation before deleting this chat",
                ));
            }
            // Worktrees may contain user edits. Deletion removes chat records only.
            super::mail::cancel_chat_batches(db, chat, "Target chat was deleted")?;
            self.purge_materialized(db, chat)?;
            db.execute("DELETE FROM commands WHERE chat=?1", [&chat.0])?;
            db.execute("DELETE FROM events WHERE chat=?1", [&chat.0])?;
            db.execute("DELETE FROM chats WHERE id=?1", [&chat.0])?;
            db.execute(
                "DELETE FROM attachment_blobs WHERE NOT EXISTS(SELECT 1 FROM attachments
                    WHERE blob=attachment_blobs.id)",
                [],
            )?;
            Ok(())
        })
    }

    pub(crate) fn draft(&self, chat: &ChatId) -> ApiResult<Draft> {
        self.read(|db| {
            read_chat(db, chat)?;
            let value: Option<String> =
                db.query_one("SELECT draft FROM chats WHERE id=?1", [&chat.0], |r| {
                    r.get(0)
                })?;
            Ok(value.map(decode).transpose()?.unwrap_or(Draft {
                text: String::new(),
                parts: Vec::new(),
            }))
        })
    }

    pub(crate) fn set_draft(&self, chat: &ChatId, draft: &Draft) -> ApiResult<()> {
        self.write(|db| {
            read_chat(db, chat)?;
            if draft.text.len() > 256 * 1024 {
                return Err(HostError::invalid("draft text is too long"));
            }
            super::prompts::validate_parts(db, chat, &draft.parts, true)?;
            db.execute(
                "UPDATE chats SET draft=?2 WHERE id=?1",
                params![chat.0, encode(draft)?],
            )?;
            Ok(())
        })
    }

    pub(crate) fn mark_read(&self, chat: &ChatId, device: &str, seq: u64) -> ApiResult<()> {
        self.write(|db| {
            read_chat(db, chat)?;
            let latest: i64 = db.query_one(
                "SELECT coalesce(max(seq),0) FROM events WHERE chat=?1",
                [&chat.0],
                |r| r.get(0),
            )?;
            let seq = i64::try_from(seq)
                .ok()
                .filter(|n| *n <= latest)
                .ok_or_else(|| HostError::invalid("read position exceeds chat history"))?;
            db.execute(
                "INSERT INTO read_positions(chat,device,seq) VALUES(?1,?2,?3) ON
                    CONFLICT(chat,device) DO UPDATE SET seq=max(seq,excluded.seq)",
                params![chat.0, device, seq],
            )?;
            Ok(())
        })
    }
}
