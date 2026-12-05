//! Each explicitly opened conversation has its own interactive, per-user task.
//! Task Scheduler owns the worker independently of the coordinator's job tree.
mod scheduler;
use super::*;
use crate::{identity::open_private, windows_pipe};
use std::sync::Arc;
use tokio::net::windows::named_pipe::NamedPipeClient;
use windows_permissions::utilities::current_process_sid;

impl Jobs {
    pub(in crate::workers) fn new(state: &Path, providers: Option<PathBuf>) -> Result<Self> {
        let state = state.canonicalize()?;
        let root = open_private(&state)?;
        let namespace = windows_pipe::namespace(&state)?;
        let directory = state.join("workers");
        let workers = open_private(&directory)?;
        Ok(Self {
            state,
            directory,
            namespace,
            providers,
            _guards: Arc::new([root, workers]),
        })
    }
    pub(in crate::workers) fn socket(&self, id: &ChatId) -> PathBuf {
        windows_pipe::path(&self.namespace, &id.0)
    }
    pub(super) fn job_file(&self, id: &ChatId) -> PathBuf {
        self.directory.join(format!("{}.task", id.0))
    }
    pub(in crate::workers) fn search_path(&self, id: &ChatId) -> Result<std::ffi::OsString> {
        let spec: scheduler::WorkerTask = serde_json::from_slice(&fs::read(self.job_file(id))?)?;
        Ok(spec
            .search_path
            .context("worker is missing its host's executable search path")?
            .into())
    }
    pub(in crate::workers) async fn connect(&self, id: &ChatId) -> Result<NamedPipeClient> {
        windows_pipe::connect(&self.socket(id)).await
    }
    pub(in crate::workers) async fn observe_exit(&self, id: &ChatId, pid: u32) -> Result<()> {
        use tokio::io::AsyncReadExt;
        let mut stream = self.connect(id).await?;
        ipc::write(
            &mut stream,
            &ipc::Request {
                chat: id.clone(),
                protocol: ipc::VERSION,
                operation: ipc::Operation::ObserveExit { pid },
            },
        )
        .await?;
        let mut byte = [0];
        ensure!(
            stream.read(&mut byte).await? == 0,
            "worker sent an unexpected exit observation response"
        );
        Ok(())
    }
    fn task_name(&self, id: &ChatId) -> String {
        format!("Agent Chat Worker {} {}", self.namespace, id.0)
    }
    pub(in crate::workers) async fn launch(&self, id: &ChatId, pin: &Pin) -> Result<()> {
        Self::checked(id)?;
        ensure!(
            Build::at(&pin.executable)?.id == pin.build_id,
            "selected worker does not match the pinned build"
        );
        let task = self.task_name(id);
        let file = self.job_file(id);
        let source = format!("org.agentchat.worker.{}.{}", self.namespace, id.0);
        let sid = current_process_sid()?.to_string();
        let executable = pin
            .executable
            .to_str()
            .context("invalid worker executable")?;
        let spec = match fs::read(&file) {
            Ok(bytes) => {
                let stored: scheduler::WorkerTask = serde_json::from_slice(&bytes)?;
                ensure!(
                    stored.source == source && stored.sid == sid && stored.executable == executable,
                    "worker task definition does not match the selected chat, user, and build"
                );
                stored
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                let spec = self.task_definition(id, source, sid, executable)?;
                // A crash before registration can retry this same exact action.
                private_json(&file, &spec)?;
                spec
            }
            Err(error) => return Err(error.into()),
        };
        tokio::task::spawn_blocking(move || scheduler::start(&task, &spec)).await??;
        Ok(())
    }
    fn task_definition(
        &self,
        id: &ChatId,
        source: String,
        sid: String,
        executable: &str,
    ) -> Result<scheduler::WorkerTask> {
        let mut args = vec![
            "--state-dir".to_owned(),
            self.state.to_str().context("invalid state path")?.into(),
            "--worker-chat".to_owned(),
            id.0.clone(),
        ];
        if let Some(path) = &self.providers {
            args.extend([
                "--providers".to_owned(),
                path.to_str().context("invalid providers path")?.to_owned(),
            ]);
        }
        Ok(scheduler::WorkerTask {
            search_path: Some(
                std::env::var("PATH").context("reading coordinator executable search path")?,
            ),
            source,
            sid,
            executable: executable.into(),
            arguments: args
                .iter()
                .map(|a| scheduler::quote_argument(a))
                .collect::<Vec<_>>()
                .join(" "),
        })
    }
    pub(in crate::workers) async fn unload(&self, id: &ChatId) -> Result<()> {
        Self::checked(id)?;
        let spec: scheduler::WorkerTask = match fs::read(self.job_file(id)) {
            Ok(bytes) => serde_json::from_slice(&bytes)?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                ensure!(
                    self.try_owner(id)?.is_some(),
                    "worker owner exists without its registered task definition"
                );
                return Ok(());
            }
            Err(e) => return Err(e.into()),
        };
        let name = self.task_name(id);
        tokio::task::spawn_blocking(move || scheduler::remove(&name, &spec)).await??;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(8);
        while self.try_owner(id)?.is_none() {
            ensure!(
                tokio::time::Instant::now() < deadline,
                "worker still owns the chat after task stop"
            );
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        fs::remove_file(self.job_file(id))?;
        Ok(())
    }
    pub(in crate::workers) async fn stop_all(&self) -> Result<()> {
        for id in self.assigned()? {
            self.unload(&id).await?;
        }
        Ok(())
    }
}
