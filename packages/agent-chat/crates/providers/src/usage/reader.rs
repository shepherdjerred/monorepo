use super::{Cache, Failure, Reading, decode};
use crate::{Program, Protocol, launchable, session::subscription_environment};
use futures_util::StreamExt;
use process_wrap::tokio::{ChildWrapper, CommandWrap, KillOnDrop};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{ChildStdin, ChildStdout},
};
use tokio_util::codec::{FramedRead, LinesCodec};

const LIMIT: usize = 2 * 1024 * 1024;
struct Child(Box<dyn ChildWrapper>, bool);
impl Drop for Child {
    fn drop(&mut self) {
        // Timeout or HTTP cancellation also kills the whole process group/job.
        // Tokio reaps the owned child when the wrapper is dropped.
        if !self.1 {
            let _ = self.0.start_kill();
        }
    }
}

fn native(program: &Program) -> Result<PathBuf, Failure> {
    let wrappers = dirs::home_dir().map(|p| p.join(".local/share/agent-bin"));
    if program.path.parent() != wrappers.as_deref() {
        return Ok(program.path.clone());
    }
    let name = program.path.file_name().ok_or(Failure::Missing)?;
    which::which_in_global(name, Some(&program.path_env))
        .ok()
        .and_then(|mut found| found.find(|p| p.parent() != wrappers.as_deref() && launchable(p)))
        .ok_or(Failure::Missing)
}
fn spawn(program: &Program, cwd: &Path, args: &[&str]) -> Result<Child, Failure> {
    let exe = native(program)?;
    let mut cmd = CommandWrap::with_new(exe, |cmd| {
        cmd.args(args)
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .env("PATH", &program.path_env)
            .env_remove("AGENT_CHAT_MAILBOX_FILE");
        subscription_environment(cmd);
    });
    #[cfg(unix)]
    cmd.wrap(process_wrap::tokio::ProcessGroup::leader());
    #[cfg(windows)]
    {
        use process_wrap::tokio::{CreationFlags, JobObject};
        cmd.wrap(CreationFlags(crate::session::CREATE_NO_WINDOW));
        cmd.wrap(JobObject);
    }
    cmd.wrap(KillOnDrop);
    cmd.spawn()
        .map(|child| Child(child, false))
        .map_err(|_| Failure::Offline)
}
async fn one_shot(program: &Program, cwd: &Path, args: &[&str]) -> Result<Value, Failure> {
    let mut child = spawn(program, cwd, args)?;
    drop(child.0.stdin().take());
    let output = child.0.stdout().take().ok_or(Failure::Offline)?;
    let mut bytes = vec![];
    output
        .take((LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| Failure::Offline)?;
    if bytes.len() > LIMIT {
        return Err(Failure::Invalid);
    }
    let status = child.0.wait().await.map_err(|_| Failure::Offline)?;
    child.1 = true;
    let data: Value = serde_json::from_slice(&bytes).map_err(|_| Failure::Offline)?;
    if !status.success() {
        return Err(if data["loggedIn"] == false {
            Failure::SignIn
        } else {
            Failure::Offline
        });
    }
    Ok(data)
}
struct Rpc {
    tx: ChildStdin,
    rx: FramedRead<ChildStdout, LinesCodec>,
    _child: Child,
}
impl Rpc {
    fn start(program: &Program, cwd: &Path, args: &[&str]) -> Result<Self, Failure> {
        let mut child = spawn(program, cwd, args)?;
        let tx = child.0.stdin().take().ok_or(Failure::Offline)?;
        let rx = FramedRead::new(
            child.0.stdout().take().ok_or(Failure::Offline)?,
            LinesCodec::new_with_max_length(LIMIT),
        );
        Ok(Self {
            tx,
            rx,
            _child: child,
        })
    }
    async fn write(&mut self, frame: Value) -> Result<(), Failure> {
        let mut buf = serde_json::to_vec(&frame).map_err(|_| Failure::Invalid)?;
        buf.push(b'\n');
        self.tx.write_all(&buf).await.map_err(|_| Failure::Offline)
    }
    async fn request(&mut self, frame: Value, id: Value, claude: bool) -> Result<Value, Failure> {
        self.write(frame).await?;
        while let Some(line) = self.rx.next().await {
            let line = line.map_err(|_| Failure::Invalid)?;
            let mut frame: Value = serde_json::from_str(&line).map_err(|_| Failure::Invalid)?;
            if claude {
                let response = &mut frame["response"];
                if response["request_id"] != id {
                    continue;
                }
                if response["subtype"] == "error" {
                    let text = response["error"]
                        .as_str()
                        .unwrap_or("")
                        .to_ascii_lowercase();
                    return Err(
                        if text.contains("unknown")
                            || text.contains("unsupported")
                            || text.contains("not supported")
                        {
                            Failure::Unsupported
                        } else {
                            Failure::Offline
                        },
                    );
                }
                if response["subtype"] != "success" {
                    return Err(Failure::Invalid);
                }
                return Ok(response["response"].take());
            }
            if frame["id"] == id {
                if !frame["error"].is_null() {
                    return Err(if frame["error"]["code"] == -32601 {
                        Failure::Unsupported
                    } else {
                        Failure::Offline
                    });
                }
                return Ok(frame["result"].take());
            }
        }
        Err(Failure::Offline)
    }
    async fn codex(&mut self, n: u64, method: &str, params: Value) -> Result<Value, Failure> {
        self.request(
            json!({"id":n,"method":method,"params":params}),
            json!(n),
            false,
        )
        .await
    }
    async fn claude(&mut self, id: &str, req: Value) -> Result<Value, Failure> {
        self.request(
            json!({"type":"control_request","request_id":id,"request":req}),
            json!(id),
            true,
        )
        .await
    }
}
fn field<'a>(obj: &'a Value, key: &str) -> Option<&'a str> {
    obj[key].as_str().filter(|s| !s.is_empty())
}

async fn claude_account(program: &Program, cwd: &Path) -> Result<Value, Failure> {
    let auth = one_shot(program, cwd, &["auth", "status", "--json"]).await?;
    if auth["loggedIn"] != true || auth["authMethod"] != "claude.ai" {
        return Err(Failure::SignIn);
    }
    Ok(auth)
}

fn claude_scope(auth: &Value) -> Option<(&str, &str, &str)> {
    Some((
        field(auth, "email")?,
        field(auth, "orgId")?,
        field(auth, "subscriptionType").unwrap_or(""),
    ))
}

pub(super) async fn fetch(
    program: &Program,
    cache: &mut Cache,
    verified: &mut bool,
    refresh: bool,
) -> Result<Reading, Failure> {
    let dir = tempfile::tempdir().map_err(|_| Failure::Offline)?;
    let cwd = dir.path();
    match program.protocol {
        Protocol::Acp => Err(Failure::Unsupported),
        Protocol::Muse => {
            cache.identify(None);
            decode::muse(&one_shot(program, cwd, &["usage", "--json"]).await?)
        }
        Protocol::Claude => {
            // Obtain the stable organization ID from the CLI itself. The SDK
            // initialization handshake supplies a display name, which may collide.
            let auth = claude_account(program, cwd).await?;
            let account = claude_scope(&auth);
            cache.identify(account);
            *verified = account.is_some();
            if let Some(value) = cache.fresh(refresh) {
                return Ok(Reading::Known(value));
            }
            let mut rpc = Rpc::start(
                program,
                cwd,
                &[
                    "--safe-mode",
                    "--no-session-persistence",
                    "-p",
                    "--verbose",
                    "--input-format",
                    "stream-json",
                    "--output-format",
                    "stream-json",
                ],
            )?;
            let init = rpc
                .claude("identity", json!({"subtype":"initialize"}))
                .await?;
            let active = &init["account"];
            if field(active, "email") != field(&auth, "email")
                || (field(active, "organization").is_some()
                    && field(active, "organization") != field(&auth, "orgName")
                    && field(active, "organization") != field(&auth, "orgId"))
            {
                return Err(Failure::Changed);
            }
            let data = rpc
                .claude(
                    "allowance",
                    json!({"subtype":"get_usage","skip_behaviors":true}),
                )
                .await;
            drop(rpc);
            // get_usage does not echo a stable organization ID. Verify it again
            // before publishing or retaining a reading if the CLI switched accounts.
            *verified = false;
            let current = claude_account(program, cwd).await?;
            if claude_scope(&current) != account {
                return Err(Failure::Changed);
            }
            *verified = account.is_some();
            decode::claude(&data?)
        }
        Protocol::Codex => {
            let mut rpc = Rpc::start(program, cwd, &["app-server"])?;
            rpc.codex(
                1,
                "initialize",
                json!({"clientInfo":{"name":"agent-chat","version":env!("CARGO_PKG_VERSION")}}),
            )
            .await?;
            rpc.write(json!({"method":"initialized"})).await?;
            let auth = rpc
                .codex(2, "account/read", json!({"refreshToken":false}))
                .await?;
            let account = &auth["account"];
            if account["type"] != "chatgpt" {
                return Err(Failure::SignIn);
            }
            let workspace = field(&auth["workspaceRouting"], "chatgptAccountId");
            let user = field(&auth, "userId").or_else(|| field(account, "email"));
            let identity = user
                .zip(workspace)
                .map(|(user, ws)| (user, ws, field(account, "planType").unwrap_or("")));
            cache.identify(identity);
            *verified = identity.is_some();
            if let Some(value) = cache.fresh(refresh) {
                return Ok(Reading::Known(value));
            }
            let data = rpc.codex(3, "account/rateLimits/read", json!({})).await?;
            if let (Some(expected), Some(actual)) = (field(&auth, "userId"), field(&data, "userId"))
                && expected != actual
            {
                return Err(Failure::Changed);
            }
            if let (Some(expected), Some(actual)) = (workspace, field(&data, "accountId"))
                && expected != actual
            {
                return Err(Failure::Changed);
            }
            decode::codex(&data)
        }
    }
}
