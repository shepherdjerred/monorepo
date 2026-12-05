//! Per-chat OS job ownership. The HTTPS coordinator may restart independently.
mod ipc;
mod jobs;
use crate::{
    error::HostError,
    sessions::Sessions,
    store::{ForkReservation, Store, active},
};
use agent_chat_protocol::{
    ChatCommand, ChatId, ChatSummary, CommandReceipt, ForkChat, UpgradeWorker, WorkerStatus,
};
use agent_chat_providers::Registry;
use anyhow::{Context, Result, ensure};
use jobs::Jobs;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs, io,
    path::{Path, PathBuf},
    sync::{Arc, Weak},
    time::Duration,
};
#[cfg(target_os = "macos")]
use tokio::net::UnixListener;
use tokio::sync::{Mutex, RwLock, watch};

pub(crate) fn worker_name() -> String {
    format!("agent-chat-worker{}", std::env::consts::EXE_SUFFIX)
}

#[derive(Clone, Serialize, Deserialize)]
struct Pin {
    executable: PathBuf,
    build_id: String,
}
struct Build {
    id: String,
    path: PathBuf,
}
impl Build {
    fn at(path: &Path) -> Result<Self> {
        let path = path
            .canonicalize()
            .context("resolve immutable runtime executable")?;
        let id = match fs::read_to_string(path.with_file_name("build-id")) {
            Ok(value) => {
                let value = value.trim();
                ensure!(
                    !value.is_empty()
                        && value.len() <= 128
                        && value
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"._-+".contains(&b)),
                    "invalid runtime build-id"
                );
                value.into()
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                use sha2::{Digest, Sha256};
                use std::io::Read;
                let mut hash = Sha256::new();
                let mut file = fs::File::open(&path)?;
                let mut buffer = [0_u8; 32768];
                loop {
                    let count = file.read(&mut buffer)?;
                    if count == 0 {
                        break;
                    }
                    hash.update(&buffer[..count]);
                }
                hex::encode(hash.finalize())
            }
            Err(e) => return Err(e.into()),
        };
        Ok(Self { id, path })
    }
    fn pin(&self) -> Pin {
        Pin {
            executable: self.path.clone(),
            build_id: self.id.clone(),
        }
    }
    /// Cargo and standalone installs can replace a binary in place. Retain a
    /// private, content-addressed copy for the same rollback guarantee as a
    /// packaged, immutable release directory.
    fn retain_standalone(self, state: &Path) -> Result<Self> {
        #[cfg(unix)]
        use std::os::unix::fs::PermissionsExt;
        if self.path.with_file_name("build-id").is_file() {
            return Ok(self);
        }
        let dir = state.join("worker-builds").join(&self.id);
        fs::create_dir_all(&dir)?;
        let path = dir.join(worker_name());
        if !path.is_file() {
            let mut file = tempfile::NamedTempFile::new_in(&dir)?;
            io::copy(&mut fs::File::open(&self.path)?, file.as_file_mut())?;
            #[cfg(unix)]
            file.as_file()
                .set_permissions(fs::Permissions::from_mode(0o500))?;
            file.as_file().sync_all()?;
            file.persist_noclobber(&path)?;
        }
        // Standalone workers are copied away from Cargo's bin directory. Carry
        // their CLI with them so managed shell commands still resolve it.
        let ctl_name = format!("agent-chatctl{}", std::env::consts::EXE_SUFFIX);
        let ctl = self.path.with_file_name(&ctl_name);
        if ctl.is_file() && !dir.join(&ctl_name).is_file() {
            let mut copy = tempfile::NamedTempFile::new_in(&dir)?;
            io::copy(&mut fs::File::open(ctl)?, copy.as_file_mut())?;
            #[cfg(unix)]
            copy.as_file()
                .set_permissions(fs::Permissions::from_mode(0o500))?;
            copy.as_file().sync_all()?;
            copy.persist_noclobber(dir.join(&ctl_name))?;
        }
        let snapshot = Self::at(&path)?;
        ensure!(
            snapshot.id == self.id,
            "standalone worker executable changed while staging its immutable copy"
        );
        Ok(snapshot)
    }
}
#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct LiveWorker {
    #[serde(default)]
    messaging: bool,
    #[serde(default)]
    targeted_stop: bool,
    chat_id: ChatId,
    build_id: String,
    protocol: u32,
    pid: u32,
}
#[derive(Serialize)]
pub(crate) struct Compatibility {
    build_id: String,
    coordinator_protocol: u32,
    worker_protocol_min: u32,
    worker_protocol_max: u32,
    schema_min: u32,
    schema_max: u32,
}
pub(crate) fn compatibility() -> Result<Compatibility> {
    Ok(Compatibility {
        build_id: Build::at(&std::env::current_exe()?)?.id,
        coordinator_protocol: 1,
        worker_protocol_min: ipc::VERSION,
        worker_protocol_max: ipc::VERSION,
        schema_min: 4,
        schema_max: 4,
    })
}
#[derive(Serialize)]
pub(crate) struct Runtime {
    build_id: String,
    coordinator_protocol: u32,
    worker_protocol_min: u32,
    worker_protocol_max: u32,
    schema_version: u32,
    workers: Vec<LiveWorker>,
    active_turns: usize,
    busy_chats: usize,
}

pub(crate) struct Workers {
    #[cfg(windows)]
    observed: Arc<std::sync::Mutex<std::collections::HashSet<(ChatId, u32)>>>,
    jobs: Jobs,
    build: Build,
    coordinator: Build,
    db: Arc<Store>,
    pub(crate) registry: Registry,
    locks: Mutex<HashMap<ChatId, Weak<Mutex<()>>>>,
    pub(crate) drained: Arc<RwLock<bool>>,
}
impl Workers {
    pub(crate) fn new(
        state: &Path,
        db: Arc<Store>,
        registry: Registry,
        providers: Option<PathBuf>,
        exe: Option<PathBuf>,
    ) -> Result<Self> {
        let coordinator = Build::at(&std::env::current_exe()?)?;
        let sibling = coordinator.path.with_file_name(worker_name());
        let executable = exe.unwrap_or_else(|| {
            if sibling.is_file() {
                sibling
            } else {
                coordinator.path.clone()
            }
        });
        Ok(Self {
            #[cfg(windows)]
            observed: Default::default(),
            jobs: Jobs::new(state, providers)?,
            build: Build::at(&executable)?.retain_standalone(state)?,
            coordinator,
            db,
            registry,
            locks: Default::default(),
            drained: Default::default(),
        })
    }

    async fn lock(&self, id: &ChatId) -> tokio::sync::OwnedMutexGuard<()> {
        let entry = {
            let mut locks = self.locks.lock().await;
            locks.retain(|_, item| item.strong_count() > 0);
            if let Some(lock) = locks.get(id).and_then(Weak::upgrade) {
                lock
            } else {
                let lock = Arc::new(Mutex::new(()));
                locks.insert(id.clone(), Arc::downgrade(&lock));
                lock
            }
        };
        entry.lock_owned().await
    }

    /// Only called with this chat's coordinator lock held. Never send or retry
    /// a mutating request as part of liveness discovery.
    async fn ensure_running(&self, id: &ChatId) -> Result<LiveWorker, HostError> {
        let pin = match self.jobs.pin(id)? {
            Some(pin) => pin,
            None => {
                let pin = self.build.pin();
                self.jobs.set_pin(id, &pin)?;
                pin
            }
        };
        if let Ok(live) = self.jobs.hello(id).await {
            if live.build_id != pin.build_id {
                return Err(HostError::conflict(
                    "Worker build does not match its pinned release",
                ));
            }
            #[cfg(windows)]
            self.observe_exit(&live)?;
            return Ok(live);
        }
        if self.jobs.try_owner(id)?.is_some() {
            self.jobs.launch(id, &pin).await?;
        }
        let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
        loop {
            if let Ok(live) = self.jobs.hello(id).await {
                if live.build_id != pin.build_id {
                    return Err(HostError::conflict(
                        "Worker did not start the selected build",
                    ));
                }
                #[cfg(windows)]
                self.observe_exit(&live)?;
                return Ok(live);
            }
            if tokio::time::Instant::now() >= deadline {
                return Err(HostError::unavailable("Chat worker did not become ready."));
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
    pub(crate) async fn restore(&self) -> Result<(), HostError> {
        // Finish the filesystem half of a delete committed by the previous
        // coordinator. A reserved fork (ready=false) still belongs to its job.
        for id in self.jobs.assigned()? {
            if self.db.chat_ready(&id)?.is_none() {
                self.jobs.unload(&id).await?;
                self.jobs.forget(&id)?;
            }
        }
        // A restarted coordinator never recovers a chat on the basis of a
        // failed handshake. Exclusive process ownership is the proof of loss.
        let busy: std::collections::HashSet<_> = self.db.busy_chats()?.into_iter().collect();
        for chat in self.db.chats()? {
            #[cfg(windows)]
            if self.jobs.pin(&chat.id)?.is_some()
                && let Ok(live) = self.jobs.hello(&chat.id).await
            {
                self.observe_exit(&live)?;
            }
            if self.jobs.previous(&chat.id)?.is_some() {
                let _guard = self.lock(&chat.id).await;
                if let Err(error) = self.recover_upgrade(&chat.id).await {
                    self.db.record(
                        &chat.id,
                        &agent_chat_protocol::ChatEvent::ControlFailed {
                            reason: format!(
                                "This chat's worker upgrade could not be recovered: {error}"
                            ),
                        },
                    )?;
                    continue;
                }
            }
            if busy.contains(&chat.id) {
                let _guard = self.lock(&chat.id).await;
                if let Some(owner) = self.jobs.try_owner(&chat.id)? {
                    self.db.recover_chat(&chat.id)?;
                    drop(owner);
                    if self.db.has_queue(&chat.id)?
                        && self.db.chat(&chat.id)?.status == agent_chat_protocol::TurnStatus::Idle
                        && let Err(error) = self.ensure_running(&chat.id).await
                    {
                        self.db.record(
                            &chat.id,
                            &agent_chat_protocol::ChatEvent::ControlFailed {
                                reason: format!("Queued follow-up could not resume: {error}"),
                            },
                        )?;
                    }
                }
            }
        }
        Ok(())
    }
    /// Task Scheduler's minimum restart interval is one minute. A held pipe
    /// provides immediate process-loss notification without polling every chat.
    #[cfg(windows)]
    fn observe_exit(&self, worker: &LiveWorker) -> Result<(), HostError> {
        let key = (worker.chat_id.clone(), worker.pid);
        if !self
            .observed
            .lock()
            .map_err(|_| anyhow::anyhow!("worker observation lock poisoned"))?
            .insert(key.clone())
        {
            return Ok(());
        }
        let jobs = self.jobs.clone();
        let db = self.db.clone();
        let observed = self.observed.clone();
        tokio::spawn(async move {
            let (chat, pid) = &key;
            loop {
                let _ = jobs.observe_exit(chat, *pid).await;
                match jobs.try_owner(chat) {
                    Ok(Some(owner)) => {
                        // The lock, not the broken transport, proves the former
                        // worker can no longer send input or commit provider events.
                        let recovered = match db.chat_ready(chat) {
                            Ok(Some(true)) => db.recover_chat(chat),
                            Ok(_) => Ok(()),
                            Err(error) => Err(error),
                        };
                        drop(owner);
                        if let Err(error) = recovered {
                            tracing::warn!(%chat,%error,"could not record worker exit");
                        }
                        break;
                    }
                    Ok(None) => {}
                    Err(error) => {
                        tracing::warn!(%chat,%error,"could not inspect worker owner");
                        break;
                    }
                }
                if jobs.hello(chat).await.is_ok_and(|next| next.pid != *pid) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            if let Ok(mut set) = observed.lock() {
                set.remove(&key);
            }
        });
        Ok(())
    }
    pub(crate) async fn dispatch(
        &self,
        chat: ChatId,
        cmd: ChatCommand,
    ) -> Result<CommandReceipt, HostError> {
        self.db.chat(&chat)?;
        let _guard = self.lock(&chat).await;
        if matches!(
            cmd.action,
            agent_chat_protocol::Action::StopTurn { .. } | agent_chat_protocol::Action::ResumeQueue
        ) {
            if let Some(receipt) = self.db.receipt(&chat, &cmd)? {
                return Ok(receipt);
            }
            let live = if matches!(cmd.action, agent_chat_protocol::Action::StopTurn { .. }) {
                self.jobs
                    .hello(&chat)
                    .await
                    .map_err(|_| HostError::conflict("Cannot stop an offline chat worker"))?
            } else {
                self.recover_upgrade(&chat).await?;
                self.ensure_running(&chat).await?
            };
            if !live.targeted_stop {
                return Err(HostError::conflict(
                    "Upgrade this chat's worker to stop a specific turn or resume its queue",
                ));
            }
            return self.jobs.call(&chat, ipc::Operation::Command(cmd)).await;
        }
        if matches!(cmd.action, agent_chat_protocol::Action::Steer { .. }) {
            self.live_for_steer(&chat).await?;
            return self.jobs.call(&chat, ipc::Operation::Command(cmd)).await;
        }
        self.recover_upgrade(&chat).await?;
        self.ensure_running(&chat).await?;
        self.jobs.call(&chat, ipc::Operation::Command(cmd)).await
    }
    pub(crate) async fn prepare(&self, chat: ChatId) -> Result<(), HostError> {
        if self.db.archived(&chat)? {
            return Ok(());
        }
        let _guard = self.lock(&chat).await;
        self.recover_upgrade(&chat).await?;
        self.ensure_running(&chat).await?;
        self.jobs.call(&chat, ipc::Operation::Prepare).await
    }
    async fn live_for_steer(&self, chat: &ChatId) -> Result<LiveWorker, HostError> {
        self.jobs
            .hello(chat)
            .await
            .map_err(|_| HostError::conflict("Cannot steer an offline chat worker"))
    }
    pub(crate) async fn verify_mail_worker(
        &self,
        chat: &ChatId,
        steer: bool,
    ) -> Result<(), HostError> {
        let _guard = self.lock(chat).await;
        let live = if steer {
            self.live_for_steer(chat).await?
        } else {
            self.recover_upgrade(chat).await?;
            self.ensure_running(chat).await?
        };
        if !live.messaging {
            return Err(HostError::conflict(
                "Upgrade this chat's worker before delivering agent messages",
            ));
        }
        Ok(())
    }
    pub(crate) async fn wake_mail(&self, chat: &ChatId) {
        // The queue is already durable. Housekeeping will pick up a missed wake.
        if let Err(error) = self.jobs.call::<()>(chat, ipc::Operation::MailQueued).await {
            tracing::debug!(%error, "queued mail wakeup was not acknowledged");
        }
    }
    pub(crate) async fn fork(
        &self,
        source: &ChatId,
        request: &ForkChat,
    ) -> Result<ChatSummary, HostError> {
        let spec = match self.db.reserve_fork(source, request)? {
            ForkReservation::Ready(chat) => return Ok(chat),
            ForkReservation::New(spec) => spec,
        };
        let child = spec.child.clone();
        let _guard = self.lock(&child).await;
        self.ensure_running(&child).await?;
        self.jobs
            .call(
                &child,
                ipc::Operation::Fork {
                    source: source.clone(),
                    sequence: request.sequence,
                    spec,
                },
            )
            .await
    }
    pub(crate) async fn delete(&self, chat: &ChatId) -> Result<(), HostError> {
        self.db.chat(chat)?;
        let _guard = self.lock(chat).await;
        if self.jobs.pin(chat)?.is_some() {
            self.ensure_running(chat).await?;
            self.jobs.call::<()>(chat, ipc::Operation::Delete).await?;
            self.jobs.unload(chat).await?;
            self.jobs.forget(chat)?;
        } else {
            self.db.delete_chat(chat)?;
        }
        Ok(())
    }
    pub(crate) async fn status(&self, id: &ChatId) -> Result<WorkerStatus, HostError> {
        self.db.chat(id)?;
        let pin = self.jobs.pin(id)?;
        let running = if pin.is_some() {
            self.jobs.hello(id).await.ok()
        } else {
            None
        };
        let worker_build = pin.map(|p| p.build_id);
        let upgrade_available = worker_build.as_ref().is_some_and(|v| *v != self.build.id);
        let reachable = running
            .as_ref()
            .is_some_and(|live| Some(&live.build_id) == worker_build.as_ref());
        Ok(WorkerStatus {
            chat_id: id.clone(),
            coordinator_build: self.coordinator.id.clone(),
            worker_build,
            available_build: self.build.id.clone(),
            running: running.is_some(),
            upgrade_available,
            targeted_stop: running.as_ref().is_some_and(|live| live.targeted_stop),
            can_upgrade: upgrade_available
                && reachable
                && self.jobs.previous(id)?.is_none()
                && self.db.can_retire(id)?,
        })
    }
    pub(crate) async fn upgrade(
        &self,
        id: &ChatId,
        request: &UpgradeWorker,
    ) -> Result<WorkerStatus, HostError> {
        let _guard = self.lock(id).await;
        let status = self.status(id).await?;
        if !status.can_upgrade || status.worker_build.as_ref() != Some(&request.expected_build) {
            return Err(HostError::conflict(
                "Worker changed or this chat is not eligible for an upgrade.",
            ));
        }
        let old = self.jobs.pin(id)?.context("worker pin missing")?;
        self.ensure_running(id).await?;
        self.jobs.stage_upgrade(id, &old)?;
        if let Err(error) = self.jobs.call::<()>(id, ipc::Operation::Retire).await {
            // An explicit refusal leaves the original provider in place.
            // Preserve the journal when the IPC acknowledgement was lost.
            if error.status == axum::http::StatusCode::CONFLICT {
                self.jobs.finish_upgrade(id)?;
            }
            return Err(error);
        }
        self.jobs.unload(id).await?;
        self.jobs.set_pin(id, &self.build.pin())?;
        if let Some(reason) = self.complete_upgrade(id, &old).await? {
            return Err(HostError::unavailable(format!(
                "Worker upgrade failed. Previous build restored: {reason}"
            )));
        }
        self.status(id).await
    }

    async fn recover_upgrade(&self, id: &ChatId) -> Result<(), HostError> {
        let Some(old) = self.jobs.previous(id)? else {
            return Ok(());
        };
        let pin = self
            .jobs
            .pin(id)?
            .context("worker selection missing during upgrade recovery")?;
        if pin.build_id != old.build_id {
            self.complete_upgrade(id, &old).await?;
        } else {
            self.ensure_running(id).await?;
            self.jobs.call::<()>(id, ipc::Operation::Resume).await?;
            self.jobs.finish_upgrade(id)?;
        }
        Ok(())
    }

    async fn complete_upgrade(
        &self,
        id: &ChatId,
        old: &Pin,
    ) -> Result<Option<HostError>, HostError> {
        let result = async {
            self.ensure_running(id).await?;
            self.jobs.call::<()>(id, ipc::Operation::Resume).await
        }
        .await;
        if let Err(error) = result {
            if active(&self.db.chat(id)?.status) || self.db.has_operations(id)? {
                return Err(HostError::conflict(
                    "A provider operation started during worker recovery. The live worker was preserved.",
                ));
            }
            self.jobs.unload(id).await?;
            self.jobs.set_pin(id, old)?;
            self.ensure_running(id).await?;
            self.jobs.call::<()>(id, ipc::Operation::Resume).await?;
            self.jobs.finish_upgrade(id)?;
            return Ok(Some(error));
        }
        self.jobs.finish_upgrade(id)?;
        Ok(None)
    }
    pub(crate) async fn runtime(&self) -> Result<Runtime, HostError> {
        let mut workers = vec![];
        for id in self.jobs.assigned()? {
            let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
            loop {
                match self.jobs.hello(&id).await {
                    Ok(worker) => {
                        workers.push(worker);
                        break;
                    }
                    Err(_) if self.jobs.try_owner(&id)?.is_some() => break,
                    Err(error) if tokio::time::Instant::now() >= deadline => return Err(error),
                    // During launchd recovery the owner lock and SQLite write
                    // precede IPC readiness. Include that live process only
                    // after it answers the versioned handshake.
                    Err(_) => tokio::time::sleep(Duration::from_millis(40)).await,
                }
            }
        }
        workers.sort_by(|a, b| a.chat_id.0.cmp(&b.chat_id.0));
        Ok(Runtime {
            build_id: self.coordinator.id.clone(),
            coordinator_protocol: 1,
            worker_protocol_min: ipc::VERSION,
            worker_protocol_max: ipc::VERSION,
            schema_version: 4,
            workers,
            busy_chats: self.db.busy_chats()?.len(),
            active_turns: self
                .db
                .chats()?
                .iter()
                .filter(|c| active(&c.status))
                .count(),
        })
    }
}

pub(crate) async fn stop(state: &Path) -> Result<()> {
    if !state.join("workers").exists() {
        return Ok(());
    }
    Jobs::new(state, None)?.stop_all().await
}

pub(crate) async fn run(state: &Path, chat: ChatId, providers: Option<PathBuf>) -> Result<()> {
    Jobs::checked(&chat)?;
    if !state.join("host.sqlite3").is_file() {
        // A deleted isolated profile must not be reconstructed by KeepAlive.
        return Ok(());
    }
    let jobs = Arc::new(Jobs::new(state, providers.clone())?);
    let _owner = jobs
        .try_owner(&chat)?
        .context("another worker already owns this chat")?;
    let build = Build::at(&std::env::current_exe()?)?;
    let Some(pin) = jobs.pin(&chat)? else {
        return Ok(());
    };
    ensure!(
        pin.executable == build.path && pin.build_id == build.id,
        "worker does not match the selected executable"
    );
    let live = LiveWorker {
        messaging: true,
        targeted_stop: true,
        chat_id: chat.clone(),
        protocol: ipc::VERSION,
        build_id: build.id,
        pid: std::process::id(),
    };
    let db = Arc::new(Store::open_worker(&state.join("host.sqlite3"))?);
    let Some(ready) = db.chat_ready(&chat)? else {
        return Ok(());
    };
    if ready {
        db.recover_chat(&chat)?;
    }
    #[cfg(target_os = "macos")]
    let registry = crate::registry(providers.as_deref())?;
    #[cfg(windows)]
    let registry = crate::configured_registry(
        Registry::discover_with_path(jobs.search_path(&chat)?),
        providers.as_deref(),
    )?;
    let sessions = Arc::new(Sessions::new(db.clone(), registry));
    let path = jobs.socket(&chat);
    #[cfg(target_os = "macos")]
    match fs::remove_file(&path) {
        Ok(()) => (),
        Err(e) if e.kind() == io::ErrorKind::NotFound => (),
        Err(e) => return Err(e.into()),
    }
    #[cfg(target_os = "macos")]
    let listener = UnixListener::bind(path)?;
    #[cfg(windows)]
    let mut listener = crate::windows_pipe::Listener::bind(path)?;
    if ready
        && db.chat(&chat)?.status == agent_chat_protocol::TurnStatus::Idle
        && db.has_queue(&chat)?
    {
        sessions.restore_queue(chat.clone());
    }
    let (stop, mut shutdown) = watch::channel(false);
    let server = Arc::new(ipc::Server {
        mail_wakeup: tokio::sync::Notify::new(),
        sessions: sessions.clone(),
        worker: live,
        stopping: stop,
        mutation: Mutex::new(()),
    });
    let mut housekeeping = tokio::time::interval(Duration::from_secs(2));
    let mut mail_deadline = None;
    let mut mail_task: Option<tokio::task::JoinHandle<()>> = None;
    loop {
        tokio::select! {
            result = listener.accept() => {
                #[cfg(target_os="macos")]
                let stream={
                    let (stream, _) = result?;
                    if stream.peer_cred()?.uid() != nix::unistd::Uid::effective().as_raw(){continue;}
                    stream
                };
                #[cfg(windows)]
                let stream=result?;
                let server=server.clone();
                tokio::spawn(async move {
                    if let Err(error)=server.serve(stream).await {
                        tracing::debug!(%error, "worker IPC client disconnected");
                    }
                });
            }
            _ = shutdown.changed() => break,
            _ = server.mail_wakeup.notified() => {}
            _ = async {
                if let Some(deadline) = mail_deadline {tokio::time::sleep_until(deadline).await;}
                else {std::future::pending::<()>().await;}
            } => {}
            _ = housekeeping.tick() => {
                if !state.join("host.sqlite3").exists() {
                    let _ = jobs.unload(&chat).await;
                    break;
                }
            }
        }
        mail_deadline = None;
        if mail_task
            .as_ref()
            .is_none_or(tokio::task::JoinHandle::is_finished)
            && let Some(delay) = db.mail_delay(&chat)?
        {
            if delay.is_zero() {
                let sessions = sessions.clone();
                let target = chat.clone();
                mail_task = Some(tokio::spawn(async move {
                    sessions.advance_mail(target).await;
                }));
            } else {
                mail_deadline = Some(tokio::time::Instant::now() + delay);
            }
        }
    }
    #[cfg(target_os = "macos")]
    jobs.socket_cleanup(&chat);
    Ok(())
}
