//! A private, size-limited, versioned request/response channel per worker.
use super::LiveWorker;
use crate::sessions::Sessions;
use crate::{error::HostError, store::ForkSource};
use agent_chat_protocol::{ChatCommand, ChatId, ErrorResponse};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{sync::Arc, time::Duration};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

pub(super) const VERSION: u32 = 1;
const LIMIT: usize = 2 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
pub(super) struct Request {
    pub(super) protocol: u32,
    pub(super) chat: ChatId,
    pub(super) operation: Operation,
}
#[derive(Serialize, Deserialize)]
pub(super) enum Operation {
    Hello,
    #[cfg(windows)]
    ObserveExit {
        pid: u32,
    },
    MailQueued,
    Prepare,
    Resume,
    Command(ChatCommand),
    Delete,
    Retire,
    Fork {
        source: ChatId,
        sequence: u64,
        spec: ForkSource,
    },
}
#[derive(Serialize, Deserialize)]
pub(super) struct Failure {
    status: u16,
    body: ErrorResponse,
}
pub(super) type Reply = Result<serde_json::Value, Failure>;
impl From<HostError> for Failure {
    fn from(e: HostError) -> Self {
        Self {
            status: e.status.as_u16(),
            body: e.body,
        }
    }
}
impl From<Failure> for HostError {
    fn from(e: Failure) -> Self {
        Self {
            status: axum::http::StatusCode::from_u16(e.status)
                .unwrap_or(axum::http::StatusCode::INTERNAL_SERVER_ERROR),
            body: e.body,
        }
    }
}

pub(super) async fn read<T: DeserializeOwned>(stream: &mut (impl AsyncRead + Unpin)) -> Result<T> {
    let len = stream.read_u32().await? as usize;
    ensure!(len <= LIMIT, "worker IPC frame too large");
    let mut bytes = vec![0; len];
    stream.read_exact(&mut bytes).await?;
    serde_json::from_slice(&bytes).context("invalid worker IPC frame")
}
pub(super) async fn write<T: Serialize>(
    stream: &mut (impl AsyncWrite + Unpin),
    value: &T,
) -> Result<()> {
    let bytes = serde_json::to_vec(value)?;
    ensure!(bytes.len() <= LIMIT, "worker IPC frame too large");
    stream.write_u32(u32::try_from(bytes.len())?).await?;
    stream.write_all(&bytes).await?;
    Ok(())
}

/// Mutations on one connection continue even if its coordinator disappears.
/// The process owns the acknowledgement and provider, the socket is a caller.
pub(super) struct Server {
    pub(super) mail_wakeup: tokio::sync::Notify,
    pub(super) sessions: Arc<Sessions>,
    pub(super) worker: LiveWorker,
    pub(super) stopping: tokio::sync::watch::Sender<bool>,
    pub(super) mutation: tokio::sync::Mutex<()>,
}

impl Server {
    pub(super) async fn serve(
        &self,
        mut stream: impl AsyncRead + AsyncWrite + Unpin,
    ) -> Result<()> {
        let request: Request =
            tokio::time::timeout(Duration::from_secs(5), read(&mut stream)).await??;
        if request.protocol != VERSION || request.chat != self.worker.chat_id {
            let reply: Reply = Err(HostError::conflict("Incompatible chat worker request").into());
            return write(&mut stream, &reply).await;
        }
        if matches!(request.operation, Operation::Hello) {
            let reply: Reply = Ok(serde_json::to_value(&self.worker)?);
            return write(&mut stream, &reply).await;
        }
        #[cfg(windows)]
        if let Operation::ObserveExit { pid } = request.operation {
            if pid == self.worker.pid {
                let mut shutdown = self.stopping.subscribe();
                if !*shutdown.borrow() {
                    // Either process can go away first. Never occupy a mutation
                    // slot or retain a monitor from a coordinator that exited.
                    tokio::select! {_ = stream.read_u8()=>{},_ = shutdown.changed()=>{}}
                }
            }
            return Ok(());
        }
        let _guard = self.mutation.lock().await;
        let stop_after = matches!(request.operation, Operation::Delete | Operation::Retire);
        let result = self.execute(request.operation).await;
        let stopping = stop_after && result.is_ok();
        let ack = write(&mut stream, &result.map_err(Failure::from)).await;
        if stopping {
            self.stopping.send_replace(true);
        }
        ack
    }

    async fn execute(&self, op: Operation) -> Result<serde_json::Value, HostError> {
        if *self.stopping.borrow() {
            return Err(HostError::unavailable("Worker is stopping."));
        }
        let chat = &self.worker.chat_id;
        match op {
            Operation::Hello => unreachable!("handshake bypasses the mutation queue"),
            #[cfg(windows)]
            Operation::ObserveExit { .. } => {
                unreachable!("exit observation bypasses the mutation queue")
            }
            Operation::MailQueued => self.mail_wakeup.notify_one(),
            Operation::Prepare => self.sessions.prepare(chat.clone()).await?,
            Operation::Resume => self.sessions.resume_now(chat).await?,
            Operation::Delete => self.sessions.delete(chat).await?,
            Operation::Retire => self.sessions.retire(chat).await?,
            Operation::Command(cmd) => {
                let receipt = self.sessions.dispatch(chat.clone(), cmd).await?;
                return serde_json::to_value(receipt)
                    .map_err(anyhow::Error::from)
                    .map_err(Into::into);
            }
            Operation::Fork {
                source,
                sequence,
                spec,
            } => {
                if spec.child != *chat {
                    return Err(HostError::conflict("Fork belongs to a different chat"));
                }
                let branch = self.sessions.finish_fork(&source, sequence, spec).await?;
                return serde_json::to_value(branch)
                    .map_err(anyhow::Error::from)
                    .map_err(Into::into);
            }
        }
        Ok(serde_json::Value::Null)
    }
}
