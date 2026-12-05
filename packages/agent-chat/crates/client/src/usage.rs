use crate::{ClientState, HostIdentity, Update, transport::Api};
use agent_chat_protocol::UsageStatus;
use std::sync::{Arc, Mutex, mpsc::Sender};

impl ClientState {
    pub(crate) fn usage_matches(&self, host: &HostIdentity, provider: &str) -> bool {
        self.host_identity.as_ref() == Some(host)
            && self
                .selected
                .as_ref()
                .is_some_and(|chat| chat.provider_id == provider)
    }
    pub(crate) fn clear_usage(&mut self) {
        self.usage = None;
        self.usage_error = None;
        self.usage_loading = false;
    }
    pub(crate) fn usage_failed(&mut self, message: String) {
        self.usage_loading = false;
        if let Some(last) = &mut self.usage
            && matches!(last.status, UsageStatus::Current | UsageStatus::Stale)
        {
            last.status = UsageStatus::Stale;
            last.message = Some(message.clone());
        }
        self.usage_error = Some(message);
    }
}

/// A slow account observation must leave the chat worker free to submit prompts,
/// acknowledge decisions, and switch hosts. Only the latest request may publish.
#[derive(Default)]
pub(crate) struct Requests(Arc<Mutex<u64>>);

impl Requests {
    pub(crate) fn invalidate(&self) {
        let mut current = self
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *current = current.wrapping_add(1);
    }
    pub(crate) fn refresh(
        &self,
        api: Api,
        host: HostIdentity,
        provider_id: String,
        force: bool,
        tx: Sender<Update>,
    ) {
        let generation = {
            let mut current = self
                .0
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            *current = current.wrapping_add(1);
            *current
        };
        let latest = Arc::clone(&self.0);
        std::thread::spawn(move || {
            let result = api.usage(&provider_id, force);
            let current = latest
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if *current == generation {
                let _ = tx.send(Update::Usage {
                    host,
                    provider_id,
                    result,
                });
            }
        });
    }
}
