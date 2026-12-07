use crate::{HostIdentity, Update, connections::Connection};
use agent_chat_protocol::ChatAttention;
use agent_chat_protocol::WorkState;
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Sender, SyncSender},
    },
    time::Duration,
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AttentionSource {
    pub identity: HostIdentity,
    pub name: String,
    /// Re-pairing replaces the observer, even for an identical URL and certificate.
    pub generation: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AttentionHost {
    pub source: AttentionSource,
    pub last_seen: Option<std::time::SystemTime>,
    pub entries: Vec<ChatAttention>,
    /// When set, entries are last-known values and may have been answered elsewhere.
    pub status: Option<String>,
}

/// Native state text, with independent work presented separately.
pub fn work_label(state: WorkState, children: usize, commands: usize) -> String {
    let mut text = match state {
        WorkState::Ready => "Ready",
        WorkState::Working => "Working",
        WorkState::WaitingOnWork => "Waiting on work",
        WorkState::WaitingForYou => "Waiting for you",
        WorkState::NeedsRecovery => "Needs recovery",
    }
    .to_owned();
    for (n, one, many) in [
        (children, "child agent", "child agents"),
        (commands, "background command", "background commands"),
    ] {
        if n > 0 {
            text.push_str(&format!(" · {n} {}", if n == 1 { one } else { many }));
        }
    }
    text
}

struct Watch {
    connection: Connection,
    source: AttentionSource,
    wake: SyncSender<()>,
    stopped: Arc<AtomicBool>,
}
impl Drop for Watch {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::Release);
        let _ = self.wake.try_send(());
    }
}

#[derive(Default)]
pub(crate) struct Observers {
    watches: Vec<Watch>,
    next: u64,
}
impl Observers {
    pub(crate) fn sync(&mut self, connections: &[Connection], tx: &Sender<Update>) {
        self.watches.retain(|w| connections.contains(&w.connection));
        let mut launches = Vec::new();
        for c in connections {
            if self.watches.iter().any(|w| w.connection == *c) {
                continue;
            }
            self.next += 1;
            let source = AttentionSource {
                identity: c.identity(),
                name: c.name.clone(),
                generation: self.next,
            };
            let stopped = Arc::new(AtomicBool::new(false));
            let (wake, rx) = mpsc::sync_channel(1);
            self.watches.push(Watch {
                connection: c.clone(),
                source: source.clone(),
                wake,
                stopped: stopped.clone(),
            });
            launches.push((c.clone(), source, stopped, rx));
        }
        let _ = tx.send(Update::AttentionSources(
            self.watches.iter().map(|w| w.source.clone()).collect(),
        ));
        // Each host has its own bounded request and timer. An unreachable host
        // cannot delay commands, or the disappearance of a decision on another host.
        for (connection, source, stopped, rx) in launches {
            let tx = tx.clone();
            std::thread::spawn(move || {
                let api = connection.api();
                let mut previous = None;
                let mut last_seen = None;
                loop {
                    let result = api
                        .as_ref()
                        .map_err(Clone::clone)
                        .and_then(|api| api.get_optional(&["attention"]))
                        .and_then(|entries| {
                            entries.ok_or_else(|| {
                                "Inbox unavailable on this host version.".to_string()
                            })
                        });
                    if stopped.load(Ordering::Acquire) {
                        return;
                    }
                    if result.is_ok() {
                        last_seen = Some(std::time::SystemTime::now());
                    }
                    if previous.as_ref() != Some(&result) {
                        previous = Some(result.clone());
                        if tx
                            .send(Update::Attention {
                                source: source.clone(),
                                last_seen,
                                result,
                            })
                            .is_err()
                        {
                            return;
                        }
                    }
                    if matches!(
                        rx.recv_timeout(Duration::from_secs(4)),
                        Err(mpsc::RecvTimeoutError::Disconnected)
                    ) || stopped.load(Ordering::Acquire)
                    {
                        return;
                    }
                }
            });
        }
    }
    pub(crate) fn refresh(&self) {
        for w in &self.watches {
            let _ = w.wake.try_send(());
        }
    }
}
