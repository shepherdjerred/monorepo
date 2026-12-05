use std::{path::Path, process::Stdio, time::Duration};

use anyhow::{Context, Result, bail};
use futures_util::StreamExt;
use process_wrap::tokio::{CommandWrap, KillOnDrop};
use tokio::{
    io::{AsyncWriteExt, BufWriter},
    process::{ChildStdin, ChildStdout},
    sync::mpsc,
};
use tokio_util::codec::{FramedRead, LinesCodec};
use uuid::Uuid;

use crate::{
    Command, Event, Program, Protocol, Session,
    wire::{Effect, Wire},
};

#[cfg(windows)]
pub(super) const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Default)]
struct LaunchOptions<'a> {
    model: Option<&'a str>,
    mode: Option<&'a str>,
    fork_turn: Option<&'a str>,
    claude_modes: Vec<String>,
    switchable_bypass: bool,
}

pub(super) async fn launch(
    program: Program,
    provider: &str,
    cwd: &Path,
    resume: Option<&str>,
    model: Option<&str>,
    mode: Option<&str>,
) -> Result<Session> {
    let mut modes = Vec::new();
    let mut switchable_bypass = false;
    if program.protocol == Protocol::Claude {
        let mut help = tokio::process::Command::new(&program.path);
        #[cfg(windows)]
        help.creation_flags(CREATE_NO_WINDOW);
        help.args(&program.args)
            .arg("--help")
            .env("AGENT_SAFE", "1")
            .env("PATH", &program.path_env)
            .current_dir(cwd)
            .stdin(Stdio::null())
            .kill_on_drop(true);
        if let Ok(Ok(output)) = tokio::time::timeout(Duration::from_secs(3), help.output()).await
            && output.status.success()
        {
            let help = String::from_utf8_lossy(&output.stdout);
            modes = claude_modes(&help);
            switchable_bypass = help.contains("--allow-dangerously-skip-permissions");
            if !switchable_bypass && mode != Some("bypassPermissions") {
                modes.retain(|v| v != "bypassPermissions");
            }
        }
    }
    launch_inner(
        program,
        provider,
        cwd,
        resume,
        LaunchOptions {
            model,
            mode,
            claude_modes: modes,
            switchable_bypass,
            ..Default::default()
        },
    )
}

fn claude_modes(help: &str) -> Vec<String> {
    let Some((_, section)) = help.split_once("--permission-mode <mode>") else {
        return vec![];
    };
    let Some((_, choices)) = section.split_once("(choices:") else {
        return vec![];
    };
    let Some((choices, _)) = choices.split_once(')') else {
        return vec![];
    };
    choices
        .split(',')
        .map(|s| s.trim().trim_matches('"'))
        .filter(|s| {
            matches!(
                *s,
                "default"
                    | "manual"
                    | "plan"
                    | "auto"
                    | "acceptEdits"
                    | "dontAsk"
                    | "bypassPermissions"
            )
        })
        .map(str::to_owned)
        .collect()
}

pub(super) fn launch_fork(
    program: Program,
    provider: &str,
    cwd: &Path,
    source: &str,
    turn: &str,
) -> Result<Session> {
    launch_inner(
        program,
        provider,
        cwd,
        Some(source),
        LaunchOptions {
            fork_turn: Some(turn),
            ..Default::default()
        },
    )
}

fn claude_permissions(
    cmd: &mut tokio::process::Command,
    mode: Option<&str>,
    switchable_bypass: bool,
) {
    cmd.args(["--permission-prompt-tool", "stdio"]);
    if switchable_bypass {
        cmd.arg("--allow-dangerously-skip-permissions");
    }
    if let Some(mode) = mode {
        cmd.args(["--permission-mode", mode]);
    }
}

fn launch_inner(
    program: Program,
    provider: &str,
    cwd: &Path,
    resume: Option<&str>,
    options: LaunchOptions<'_>,
) -> Result<Session> {
    let LaunchOptions {
        model,
        mode,
        fork_turn,
        claude_modes,
        switchable_bypass,
    } = options;
    let claude_id = resume
        .map(str::to_owned)
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let mut cmd = CommandWrap::with_new(&program.path, |cmd| {
        cmd.args(&program.args)
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .env("AGENT_SAFE", "1")
            .env("PATH", &program.path_env);
        if let Some(mailbox) = &program.mailbox {
            cmd.env("AGENT_CHAT_MAILBOX_FILE", mailbox);
        } else {
            cmd.env_remove("AGENT_CHAT_MAILBOX_FILE");
        }
        subscription_environment(cmd);
        if program.protocol == Protocol::Claude {
            claude_permissions(cmd, mode, switchable_bypass);
            cmd.args([
                "-p",
                "--verbose",
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
                "--include-partial-messages",
            ]);
            if let Some(model) = model {
                cmd.arg("--model").arg(model);
            }
            if let Some(source) = resume {
                cmd.arg("--resume").arg(source);
            }
            if resume.is_none() {
                cmd.arg("--session-id").arg(&claude_id);
            }
        }
    });
    #[cfg(unix)]
    cmd.wrap(process_wrap::tokio::ProcessGroup::leader());
    #[cfg(windows)]
    {
        use process_wrap::tokio::{CreationFlags, JobObject};
        cmd.wrap(CreationFlags(CREATE_NO_WINDOW));
        cmd.wrap(JobObject);
    }
    cmd.wrap(KillOnDrop);
    let mut child = cmd.spawn().with_context(|| format!("launch {provider}"))?;
    let stdin = child.stdin().take().context("provider stdin unavailable")?;
    let stdout = child
        .stdout()
        .take()
        .context("provider stdout unavailable")?;
    let mut stderr = child
        .stderr()
        .take()
        .context("provider stderr unavailable")?;
    let (commands, receiver) = mpsc::channel(32);
    let (sender, events) = mpsc::channel(128);
    let mut wire = Wire::new(program.protocol, provider, cwd, resume, claude_id);
    wire.model = model.map(str::to_owned);
    wire.mode = mode.map(str::to_owned);
    wire.rich.claude_cli_modes = claude_modes;
    wire.rich.fork_turn = fork_turn.map(str::to_owned);
    tokio::spawn(async move {
        // stderr can contain provider diagnostics or authentication URLs. Drain without persisting it.
        let drain =
            tokio::spawn(async move { tokio::io::copy(&mut stderr, &mut tokio::io::sink()).await });
        let result = run(wire, stdin, stdout, receiver, &sender).await;
        let cleanup = match tokio::time::timeout(Duration::from_secs(2), child.wait()).await {
            Ok(status) => status.map(|_| ()),
            Err(_) => Box::into_pin(child.kill()).await,
        };
        drain.abort();
        if let Err(e) = result.and(cleanup.context("reap provider process")) {
            let _ = sender
                .send(Event::ConnectionLost {
                    message: e.to_string(),
                })
                .await;
        }
        let _ = sender.send(Event::Closed).await;
    });
    Ok(Session { commands, events })
}

pub(super) fn subscription_environment(cmd: &mut tokio::process::Command) {
    for key in [
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_AUTH_TOKEN",
        "ANTHROPIC_BASE_URL",
        "ANTHROPIC_CUSTOM_HEADERS",
        "CLAUDE_CODE_OAUTH_TOKEN",
        "CLAUDE_CODE_USE_BEDROCK",
        "CLAUDE_CODE_USE_VERTEX",
        "CLAUDE_CODE_USE_FOUNDRY",
        "OPENAI_API_KEY",
        "OPENAI_BASE_URL",
        "CODEX_API_KEY",
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
        "GOOGLE_GENAI_USE_VERTEXAI",
        "CURSOR_API_KEY",
        "CURSOR_AUTH_TOKEN",
        "XAI_API_KEY",
        "GROK_API_KEY",
        "MOONSHOT_API_KEY",
        "KIMI_API_KEY",
        "META_API_KEY",
        "BUGSINK_TOKEN",
        "GRAFANA_API_KEY",
        "DISCORD_USER_TOKEN",
        "DISCORD_BOT_TOKEN",
        "POSTHOG_CLI_API_KEY",
        "ARGOCD_AUTH_TOKEN",
        "WOODPECKER_TOKEN",
        "CF_API_TOKEN",
        "CLOUDFLARE_API_TOKEN",
        "OP_SERVICE_ACCOUNT_TOKEN",
        "CLAUDECODE",
    ] {
        cmd.env_remove(key);
    }
}

async fn run(
    mut wire: Wire,
    stdin: ChildStdin,
    stdout: ChildStdout,
    mut commands: mpsc::Receiver<Command>,
    events: &mpsc::Sender<Event>,
) -> Result<()> {
    let mut writer = BufWriter::new(stdin);
    let mut reader = FramedRead::new(stdout, LinesCodec::new_with_max_length(16 * 1024 * 1024));
    let startup_deadline = tokio::time::sleep(Duration::from_secs(90));
    tokio::pin!(startup_deadline);
    let mut effects = wire.initialize();
    let mut deferred = None;
    let mut terminal_refresh = tokio::time::interval(Duration::from_secs(3));
    terminal_refresh.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        for effect in effects.drain(..) {
            match effect {
                Effect::Send(value) => {
                    let mut bytes = serde_json::to_vec(&value)?;
                    bytes.push(b'\n');
                    // A partially written RPC must never be retried from its first byte.
                    tokio::time::timeout(Duration::from_secs(15), async {
                        writer.write_all(&bytes).await?;
                        writer.flush().await
                    })
                    .await
                    .context("provider write timed out")??;
                }
                Effect::Emit(event) => {
                    if events.send(event).await.is_err() {
                        return Ok(());
                    }
                }
                Effect::Select { .. } | Effect::Rpc { .. } => bail!("unresolved provider decision"),
            }
        }
        if wire.ready
            && let Some(command) = deferred.take()
        {
            effects = wire.dispatch(command);
            continue;
        }
        tokio::select! {
            _ = terminal_refresh.tick(), if !wire.rich.codex_terminals.is_empty() => {
                effects = wire.refresh_terminals();
            }
            _ = events.closed() => return Ok(()),
            _ = &mut startup_deadline, if !wire.ready => bail!("provider initialization timed out"),
            command = commands.recv() => match command {
                None | Some(Command::Close) => return Ok(()),
                Some(command) if wire.ready => {
                    effects = wire.dispatch(command);
                }
                Some(Command::Cancel) if deferred.is_some() => {
                    deferred = None;
                    effects = vec![Effect::Emit(Event::Done)];
                }
                Some(command @ (Command::Prompt { .. } | Command::Input { .. })) if deferred.is_none() => deferred = Some(command),
                Some(command) => effects.push(wire.rejected(&command,"provider is still initializing".into())),
            },
            next = reader.next() => {
                let line = next.context("provider closed its output")??;
                if line.trim().is_empty() { continue; }
                let frame = serde_json::from_str(&line).context("invalid JSON on provider stdout")?;
                effects = wire.frame(frame)?;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::claude_permissions;
    use std::ffi::OsStr;

    #[test]
    fn claude_keeps_stdio_approvals_with_native_and_explicit_modes() {
        for (mode, switchable, expected) in [
            (None, false, vec!["--permission-prompt-tool", "stdio"]),
            (
                None,
                true,
                vec![
                    "--permission-prompt-tool",
                    "stdio",
                    "--allow-dangerously-skip-permissions",
                ],
            ),
            (
                Some("plan"),
                false,
                vec![
                    "--permission-prompt-tool",
                    "stdio",
                    "--permission-mode",
                    "plan",
                ],
            ),
        ] {
            let mut command = tokio::process::Command::new("claude");
            claude_permissions(&mut command, mode, switchable);
            assert!(
                command
                    .as_std()
                    .get_args()
                    .eq(expected.into_iter().map(OsStr::new))
            );
        }
    }
}
