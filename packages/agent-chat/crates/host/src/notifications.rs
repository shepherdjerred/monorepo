//! Cross-process wakeups are hints. Ordered events and cursors live in SQLite.
use anyhow::{Result, ensure};
use nix::unistd::Uid;
use std::{
    fs, io,
    os::unix::{
        fs::{DirBuilderExt, FileTypeExt, MetadataExt},
        net::UnixDatagram,
    },
    path::{Path, PathBuf},
};
use tokio::sync::watch;

pub(crate) fn socket_dir(state: &Path) -> Result<PathBuf> {
    let uid = Uid::effective();
    let hash = crate::store::digest(state.canonicalize()?.as_os_str().as_encoded_bytes());
    let path = PathBuf::from(format!("/tmp/agent-chat-{uid}-{}", &hash[..16]));
    match fs::DirBuilder::new().mode(0o700).create(&path) {
        Ok(()) => (),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
        Err(e) => return Err(e.into()),
    }
    let meta = fs::symlink_metadata(&path)?;
    ensure!(
        meta.is_dir() && meta.uid() == uid.as_raw() && meta.mode() & 0o077 == 0,
        "worker socket directory must be private to this user"
    );
    Ok(path)
}

pub(crate) struct Publisher {
    socket: UnixDatagram,
    destination: PathBuf,
}
impl Publisher {
    pub(crate) fn new(state: &Path) -> Result<Self> {
        let socket = UnixDatagram::unbound()?;
        socket.set_nonblocking(true)?;
        Ok(Self {
            socket,
            destination: socket_dir(state)?.join("changes.sock"),
        })
    }
    pub(crate) fn committed(&self) {
        // The daemon may be offline, or its socket buffer already contains a
        // wakeup. Neither should delay a provider or invalidate its commit.
        let _ = self.socket.send_to(&[1], &self.destination);
    }
}

pub(crate) struct Listener {
    task: tokio::task::JoinHandle<()>,
    path: PathBuf,
}
impl Listener {
    /// Call only while holding the coordinator's exclusive state-directory lock.
    pub(crate) fn start(state: &Path, changed: watch::Sender<u64>) -> Result<Self> {
        let path = socket_dir(state)?.join("changes.sock");
        match fs::symlink_metadata(&path) {
            Ok(meta) => {
                ensure!(
                    meta.file_type().is_socket(),
                    "unexpected file at worker notification socket"
                );
                fs::remove_file(&path)?;
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => (),
            Err(e) => return Err(e.into()),
        }
        let socket = tokio::net::UnixDatagram::bind(&path)?;
        let task = tokio::spawn(async move {
            let mut byte = [0; 1];
            while socket.recv(&mut byte).await.is_ok() {
                changed.send_modify(|generation| *generation = generation.wrapping_add(1));
            }
        });
        Ok(Self { task, path })
    }
}
impl Drop for Listener {
    fn drop(&mut self) {
        self.task.abort();
        let _ = fs::remove_file(&self.path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn worker_publishes_again_after_coordinator_rebinds() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let publisher = Publisher::new(dir.path())?;
        let (sender, mut observer) = watch::channel(0);
        let listener = Listener::start(dir.path(), sender.clone())?;
        publisher.committed();
        tokio::time::timeout(std::time::Duration::from_secs(2), observer.changed()).await??;
        drop(listener);
        publisher.committed();
        let restored = Listener::start(dir.path(), sender)?;
        publisher.committed();
        tokio::time::timeout(std::time::Duration::from_secs(2), observer.changed()).await??;
        drop(restored);
        fs::remove_dir(socket_dir(dir.path())?)?;
        Ok(())
    }
}
