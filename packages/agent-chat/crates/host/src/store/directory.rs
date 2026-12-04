use super::*;
use agent_chat_protocol::{AgentChatInfo, WorkState};
use std::collections::HashMap;

impl Store {
    /// Time until the first queued agent batch can run on this worker.
    #[cfg(any(target_os = "macos", windows))]
    pub(crate) fn mail_delay(&self, chat: &ChatId) -> ApiResult<Option<std::time::Duration>> {
        self.read(|db| {
            let due: Option<i64> = db
                .query_row(
                    "SELECT b.due FROM chats c JOIN mail_batches b
                     ON c.id=b.chat AND json_extract(c.queue,'$[0].id')=b.id
                     WHERE c.id=?1 AND b.sealed IN (0,2) AND c.ready=1 AND c.archived=0
                     AND json_extract(c.status,'$.kind')='idle' AND NOT EXISTS(
                         SELECT 1 FROM operations WHERE chat=c.id
                         AND json_extract(action,'$.control.type')='compact')",
                    [&chat.0],
                    |row| row.get(0),
                )
                .optional()?;
            Ok(due.map(|deadline| {
                let remaining = deadline.saturating_sub(mail::now()).max(0);
                std::time::Duration::from_millis(remaining.unsigned_abs())
            }))
        })
    }

    /// A single snapshot for discovery and optimistic steering.
    pub(crate) fn agent_directory(&self, host_id: &str) -> ApiResult<Vec<AgentChatInfo>> {
        self.read(|connection| {
            let db = connection.unchecked_transaction()?;
            let mut activity = attention::rows(&db)?
                .into_iter()
                .map(|entry| (entry.chat.id.0.clone(), entry))
                .collect::<HashMap<_, _>>();
            let mut statement = db.prepare(
                "SELECT c.id, c.title, p.name, c.provider, c.status, c.provider_turn,
                 coalesce(json_extract(c.session_caps,'$.steer'),0)
                 FROM chats c JOIN projects p ON p.id=c.project
                 WHERE c.ready=1 AND c.archived=0 ORDER BY c.updated_at DESC,c.id",
            )?;
            let mut rows = statement.query([])?;
            let mut chats = Vec::new();
            while let Some(row) = rows.next()? {
                let id: String = row.get(0)?;
                let info = activity.remove(&id);
                let status = decode(row.get(4)?)?;
                let turn: Option<String> = row.get(5)?;
                let can_steer =
                    status == TurnStatus::Running && turn.is_some() && row.get::<_, bool>(6)?;
                chats.push(AgentChatInfo {
                    address: format!("{host_id}/{id}"),
                    title: row.get(1)?,
                    project: row.get(2)?,
                    provider: row.get(3)?,
                    status,
                    turn,
                    can_steer,
                    state: info.as_ref().map_or(WorkState::Ready, |r| r.state),
                    children: info.as_ref().map_or(0, |r| r.children),
                    commands: info.as_ref().map_or(0, |r| r.commands),
                    request: info.as_ref().and_then(|r| r.request),
                    reason: info.map_or_else(String::new, |r| r.reason),
                });
            }
            Ok(chats)
        })
    }
}
