//! Worker commits are durable in SQLite. A coalesced, best-effort wakeup
//! lets the coordinator's event readers return immediately across processes.
use crate::windows_pipe;
use anyhow::Result;
use std::{path::Path, sync::Arc, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    sync::{Notify, watch},
    task::JoinHandle,
};

pub(crate) struct Publisher {
    wake: Arc<Notify>,
    task: JoinHandle<()>,
}
impl Publisher {
    pub(crate) fn new(state: &Path) -> Result<Self> {
        let name = windows_pipe::path(&windows_pipe::namespace(state)?, "changes");
        let wake = Arc::new(Notify::new());
        let pending = wake.clone();
        let task = tokio::spawn(async move {
            loop {
                pending.notified().await;
                // A worker's provider never waits for a coordinator to start.
                let _ = tokio::time::timeout(Duration::from_secs(1), async {
                    let mut stream = windows_pipe::connect(&name).await?;
                    stream.write_u8(1).await?;
                    Ok::<_, anyhow::Error>(())
                })
                .await;
            }
        });
        Ok(Self { wake, task })
    }
    pub(crate) fn committed(&self) {
        self.wake.notify_one();
    }
}
impl Drop for Publisher {
    fn drop(&mut self) {
        self.task.abort();
    }
}

pub(crate) struct Listener(JoinHandle<()>);
impl Listener {
    pub(crate) fn start(state: &Path, changed: watch::Sender<u64>) -> Result<Self> {
        let name = windows_pipe::path(&windows_pipe::namespace(state)?, "changes");
        let mut listener = windows_pipe::Listener::bind(name)?;
        Ok(Self(tokio::spawn(async move {
            while let Ok(mut stream) = listener.accept().await {
                let changed = changed.clone();
                tokio::spawn(async move {
                    if matches!(
                        tokio::time::timeout(Duration::from_secs(2), stream.read_u8()).await,
                        Ok(Ok(1))
                    ) {
                        changed.send_modify(|n| *n = n.wrapping_add(1));
                    }
                });
            }
        })))
    }
}
impl Drop for Listener {
    fn drop(&mut self) {
        self.0.abort();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn an_existing_worker_notifies_a_replacement_coordinator() -> Result<()> {
        let profile = tempfile::tempdir()?;
        let publisher = Publisher::new(profile.path())?;
        let (changed, mut reader) = watch::channel(0);
        let mut listener = Listener::start(profile.path(), changed.clone())?;
        publisher.committed();
        tokio::time::timeout(Duration::from_secs(2), reader.changed()).await??;
        listener.0.abort();
        let _ = (&mut listener.0).await;
        drop(listener);
        let _replacement = Listener::start(profile.path(), changed)?;
        publisher.committed();
        tokio::time::timeout(Duration::from_secs(2), reader.changed()).await??;
        Ok(())
    }
}
