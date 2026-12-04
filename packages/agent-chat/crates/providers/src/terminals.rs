use agent_chat_core::{ActivityKind, WorkKind};
use anyhow::{Context, Result};
use serde_json::{Value, json};

use crate::wire::{Effect, Wire, string};

impl Wire {
    /// The server owns background process IDs. A completed command item can
    /// leave a shell alive; refresh the authoritative list after it settles.
    pub(super) fn refresh_terminals(&mut self) -> Vec<Effect> {
        if self.rich.codex_terminal_query || self.rich.codex_terminal_unsupported {
            return vec![];
        }
        self.rich.codex_terminal_query = true;
        self.rich.codex_terminal_page.clear();
        vec![self.rpc(
            "thread/backgroundTerminals/list",
            json!({"threadId":self.session}),
        )]
    }

    pub(super) fn terminal_page(&mut self, result: &Value) -> Result<Vec<Effect>> {
        let mut events = vec![];
        for row in result["data"]
            .as_array()
            .context("missing background terminals")?
        {
            let process = string(row, "processId")?;
            let id = format!("terminal:{process}");
            self.rich.codex_terminal_page.insert(id.clone());
            let title = row["command"].as_str().unwrap_or("Background command");
            let mut item = self.item(id.clone(), ActivityKind::Command, title);
            item.title = title.into();
            item.work = Some(WorkKind::BackgroundCommand);
            item.parent_id = row["itemId"].as_str().map(str::to_owned);
            item.status = "background".into();
            item.actions = vec!["stop".into()];
            self.rich.task_keys.insert(id.clone(), process.into());
            if self.rich.items.get(&id) != Some(&item) {
                events.push(self.activity(item));
            }
        }
        if let Some(cursor) = result["nextCursor"].as_str() {
            events.push(self.rpc(
                "thread/backgroundTerminals/list",
                json!({"threadId":self.session,"cursor":cursor}),
            ));
            return Ok(events);
        }
        self.rich.codex_terminal_query = false;
        let current = std::mem::take(&mut self.rich.codex_terminal_page);
        let previous = std::mem::replace(&mut self.rich.codex_terminals, current);
        for id in previous {
            if !self.rich.codex_terminals.contains(&id)
                && let Some(mut item) = self.rich.items.get(&id).cloned()
            {
                item.status = "no longer listed".into();
                item.actions.clear();
                self.rich.task_keys.remove(&id);
                events.push(self.activity(item));
            }
        }
        Ok(events)
    }
}
