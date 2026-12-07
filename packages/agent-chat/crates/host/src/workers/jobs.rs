use super::{Build, LiveWorker, Pin, ipc};
use crate::{error::HostError, identity::private_json};
use agent_chat_protocol::ChatId;
use anyhow::{Context, Result, ensure};
use fs2::FileExt;
use std::{
    fs::{self, File, OpenOptions},
    io,
    path::{Path, PathBuf},
    time::Duration,
};

#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

#[derive(Clone)]
pub(super) struct Jobs {
    pub(super) state: PathBuf,
    pub(super) directory: PathBuf,
    #[cfg(target_os = "macos")]
    sockets: PathBuf,
    #[cfg(windows)]
    _guards: std::sync::Arc<[File; 2]>,
    namespace: String,
    providers: Option<PathBuf>,
}
impl Jobs {
    pub(super) fn checked(id: &ChatId) -> Result<()> {
        ensure!(
            uuid::Uuid::parse_str(&id.0).is_ok_and(|u| u.to_string() == id.0),
            "invalid worker chat identifier"
        );
        Ok(())
    }

    fn pin_path(&self, id: &ChatId) -> PathBuf {
        self.directory.join(format!("{}.json", id.0))
    }

    pub(super) fn pin(&self, id: &ChatId) -> Result<Option<Pin>> {
        Self::checked(id)?;
        match fs::read(self.pin_path(id)) {
            Ok(b) => Ok(Some(serde_json::from_slice(&b)?)),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }
    pub(super) fn set_pin(&self, id: &ChatId, pin: &Pin) -> Result<()> {
        Self::checked(id)?;
        private_json(&self.pin_path(id), pin)
    }
    pub(super) fn stage_upgrade(&self, id: &ChatId, old: &Pin) -> Result<()> {
        private_json(&self.directory.join(format!("{}.upgrade", id.0)), old)
    }
    pub(super) fn previous(&self, id: &ChatId) -> Result<Option<Pin>> {
        match fs::read(self.directory.join(format!("{}.upgrade", id.0))) {
            Ok(bytes) => Ok(Some(serde_json::from_slice(&bytes)?)),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }
    pub(super) fn finish_upgrade(&self, id: &ChatId) -> Result<()> {
        fs::remove_file(self.directory.join(format!("{}.upgrade", id.0)))?;
        Ok(())
    }
    pub(super) fn forget(&self, id: &ChatId) -> Result<()> {
        let paths = [self.pin_path(id), self.job_file(id)];
        for path in paths {
            match fs::remove_file(path) {
                Ok(()) => (),
                Err(e) if e.kind() == io::ErrorKind::NotFound => (),
                Err(e) => return Err(e.into()),
            }
        }
        Ok(())
    }
    pub(super) fn assigned(&self) -> Result<Vec<ChatId>> {
        let mut ids = vec![];
        for file in fs::read_dir(&self.directory)? {
            let path = file?.path();
            if path.extension().is_some_and(|s| s == "json") {
                let id = ChatId(
                    path.file_stem()
                        .context("missing worker ID")?
                        .to_str()
                        .context("invalid worker ID")?
                        .into(),
                );
                Self::checked(&id)?;
                ids.push(id);
            }
        }
        Ok(ids)
    }
    pub(super) fn try_owner(&self, id: &ChatId) -> Result<Option<File>> {
        Self::checked(id)?;
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(self.directory.join(format!("{}.lock", id.0)))?;
        match FileExt::try_lock_exclusive(&file) {
            Ok(()) => Ok(Some(file)),
            Err(e) if e.raw_os_error() == fs2::lock_contended_error().raw_os_error() => Ok(None),
            Err(e) => Err(e.into()),
        }
    }
    pub(super) async fn call<T: serde::de::DeserializeOwned>(
        &self,
        id: &ChatId,
        op: ipc::Operation,
    ) -> Result<T, HostError> {
        let call = async {
            let mut stream = self
                .connect(id)
                .await
                .context("connecting to this chat's worker")?;
            ipc::write(
                &mut stream,
                &ipc::Request {
                    chat: id.clone(),
                    protocol: ipc::VERSION,
                    operation: op,
                },
            )
            .await?;
            ipc::read::<ipc::Reply>(&mut stream).await
        };
        let reply = tokio::time::timeout(Duration::from_secs(180), call)
            .await
            .map_err(|_| {
                HostError::unavailable(
                    "Worker response timed out. Recheck the chat before retrying.",
                )
            })?
            .map_err(|e| HostError::unavailable(format!("Worker communication failed: {e:#}")))?;
        Ok(serde_json::from_value(reply.map_err(HostError::from)?)
            .context("invalid worker response")?)
    }
    pub(super) async fn hello(&self, id: &ChatId) -> Result<LiveWorker, HostError> {
        let live: LiveWorker =
            tokio::time::timeout(Duration::from_secs(2), self.call(id, ipc::Operation::Hello))
                .await
                .map_err(|_| HostError::unavailable("Worker handshake timed out."))??;
        if live.chat_id != *id || live.protocol != ipc::VERSION {
            return Err(HostError::conflict("Incompatible chat worker handshake"));
        }
        Ok(live)
    }
}
