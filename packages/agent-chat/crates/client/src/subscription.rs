//! One cancellable cursor reader per open conversation. Keep long reads off the
//! command worker so Stop and approval replies can always reach the host.
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::time::Duration;

use crate::{Update, transport::Api};
use agent_chat_protocol::ChatId;

pub(super) struct Subscription(Arc<Mutex<bool>>, Arc<AtomicU64>);

impl Drop for Subscription {
    fn drop(&mut self) {
        if let Ok(mut active) = self.0.lock() {
            *active = false;
        }
    }
}

impl Subscription {
    pub(super) fn cursor(&self) -> u64 {
        self.1.load(Ordering::Acquire)
    }
    pub(super) fn start(api: Api, chat: ChatId, mut cursor: u64, tx: mpsc::Sender<Update>) -> Self {
        let active = Arc::new(Mutex::new(true));
        let delivered = Arc::new(AtomicU64::new(cursor));
        let guard = Self(Arc::clone(&active), Arc::clone(&delivered));
        std::thread::spawn(move || {
            let mut delay = Duration::from_secs(1);
            let mut usage_revision = 0;
            loop {
                let result = api.events(&chat.0, cursor, usage_revision);
                let Ok(live) = active.lock() else { return };
                if !*live {
                    return;
                }
                match result {
                    Ok((records, revision)) => {
                        delay = Duration::from_secs(1);
                        if let Some(next) = revision
                            && next != usage_revision
                        {
                            usage_revision = next;
                            if tx.send(Update::UsageInvalidated(chat.clone())).is_err() {
                                return;
                            }
                        }
                        if let Some(last) = records.last() {
                            cursor = last.sequence;
                            if tx
                                .send(Update::Events {
                                    chat: chat.clone(),
                                    records,
                                })
                                .is_err()
                            {
                                return;
                            }
                            delivered.store(cursor, Ordering::Release);
                        }
                    }
                    Err(error) => {
                        if tx.send(Update::Offline(error)).is_err() {
                            return;
                        }
                        drop(live);
                        std::thread::sleep(delay);
                        delay = (delay * 2).min(Duration::from_secs(15));
                    }
                }
            }
        });
        guard
    }
}
