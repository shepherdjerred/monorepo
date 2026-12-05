//! Local, subscription-backed coding agents. Each connection owns its subprocess.
mod acp;
mod claude;
mod codex;
mod muse;
mod questions;
mod rich;
mod session;
mod terminals;
#[cfg(test)]
mod tests;
mod usage;
mod wire;

use std::{
    ffi::{OsStr, OsString},
    path::{Path, PathBuf},
};

use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ProviderInfo {
    pub id: String,
    pub name: String,
    pub available: bool,
}

/// An explicitly configured local ACP executable. Arguments are passed directly.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcpProvider {
    pub id: String,
    pub name: String,
    pub command: PathBuf,
    #[serde(default)]
    pub args: Vec<String>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Protocol {
    Acp,
    Claude,
    Codex,
    Muse,
}

#[derive(Clone)]
struct Program {
    usage: std::sync::Arc<tokio::sync::Mutex<usage::Cache>>,
    path: PathBuf,
    args: Vec<String>,
    protocol: Protocol,
    path_env: OsString,
    mailbox: Option<PathBuf>,
}

#[derive(Clone)]
pub struct Registry {
    search_path: OsString,
    providers: Vec<ProviderInfo>,
    programs: Vec<Program>,
}

impl Registry {
    /// Give provider processes access to the current chat's scoped messaging CLI.
    pub fn for_mailbox(&self, mailbox: PathBuf) -> Result<Self> {
        let mut registry = self.clone();
        let executable = std::env::current_exe()?;
        let bin = executable
            .parent()
            .ok_or_else(|| anyhow::anyhow!("missing host executable directory"))?;
        for program in &mut registry.programs {
            program.mailbox = Some(mailbox.clone());
            program.path_env = std::env::join_paths(
                std::iter::once(bin.to_owned()).chain(std::env::split_paths(&program.path_env)),
            )?;
        }
        Ok(registry)
    }
    pub fn discover() -> Self {
        Self::discover_with_path(std::env::var_os("PATH").unwrap_or_default())
    }

    /// Resolve programs using the path supplied by the owning desktop host.
    /// An OS-supervised worker can have a different ambient environment.
    pub fn discover_with_path(inherited: OsString) -> Self {
        let mut registry = Self {
            search_path: discovery_path(inherited, dirs::home_dir().as_deref()),
            providers: vec![],
            programs: vec![],
        };
        for (id, name, protocol, command, args) in [
            (
                "codex",
                "Codex",
                Protocol::Codex,
                "codex",
                &["app-server"][..],
            ),
            ("claude", "Claude Code", Protocol::Claude, "claude", &[]),
            ("muse", "Meta Muse Code", Protocol::Muse, "muse", &["serve"]),
            (
                "antigravity",
                "Google Antigravity",
                Protocol::Acp,
                "agy",
                &["acp"],
            ),
            // Grok also installs a binary called "agent". Both vendors' binaries
            // can coexist on PATH, so select Cursor's uniquely named launcher.
            ("cursor", "Cursor", Protocol::Acp, "cursor-agent", &["acp"]),
            (
                "grok",
                "Grok Build",
                Protocol::Acp,
                "grok",
                &["agent", "stdio"],
            ),
            ("kimi", "Kimi Code", Protocol::Acp, "kimi", &["acp"]),
        ] {
            registry.add(
                id.into(),
                name.into(),
                protocol,
                command.into(),
                args.iter().map(|s| (*s).into()).collect(),
            );
        }
        registry
    }

    fn add(
        &mut self,
        id: String,
        name: String,
        protocol: Protocol,
        command: PathBuf,
        args: Vec<String>,
    ) {
        let path_env = self.search_path.clone();
        let wrapper_dir = dirs::home_dir().map(|p| p.join(".local/share/agent-bin"));
        let resolved = resolve(&command, &path_env, wrapper_dir.as_deref());
        self.providers.push(ProviderInfo {
            id,
            name,
            available: resolved.is_some(),
        });
        self.programs.push(Program {
            usage: Default::default(),
            protocol,
            path: resolved.unwrap_or(command),
            args,
            path_env,
            mailbox: None,
        });
    }

    pub fn with_acp(mut self, config: AcpProvider) -> Result<Self> {
        ensure!(
            !config.id.is_empty()
                && config
                    .id
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'),
            "invalid ACP provider ID"
        );
        ensure!(
            !config.name.trim().is_empty() && !config.command.as_os_str().is_empty(),
            "missing ACP name or executable"
        );
        ensure!(
            !self.providers.iter().any(|p| p.id == config.id),
            "duplicate provider ID"
        );
        self.add(
            config.id,
            config.name,
            Protocol::Acp,
            config.command,
            config.args,
        );
        Ok(self)
    }

    pub fn list(&self) -> &[ProviderInfo] {
        &self.providers
    }

    pub async fn start(&self, provider: &str, cwd: &Path, resume: Option<&str>) -> Result<Session> {
        self.start_with_options(provider, cwd, resume, None, None)
            .await
    }

    pub async fn start_with_options(
        &self,
        provider: &str,
        cwd: &Path,
        resume: Option<&str>,
        model: Option<&str>,
        mode: Option<&str>,
    ) -> Result<Session> {
        let index = self
            .providers
            .iter()
            .position(|p| p.id == provider)
            .ok_or_else(|| anyhow::anyhow!("unknown provider {provider:?}"))?;
        ensure!(
            self.providers[index].available,
            "{} executable is unavailable on this host",
            self.providers[index].name
        );
        let cwd = std::fs::canonicalize(cwd)?;
        ensure!(cwd.is_dir(), "working directory must be a directory");
        let program = self.programs[index].clone();
        if program.protocol == Protocol::Muse {
            ensure!(
                mode.is_none_or(|s| matches!(
                    s,
                    "onRequest" | "promptUnmatched" | "denyUnmatched" | "allowAll"
                )),
                "unsupported Muse approval mode"
            );
        }
        if program.protocol == Protocol::Claude {
            ensure!(
                mode.is_none_or(|s| matches!(
                    s,
                    "manual"
                        | "default"
                        | "plan"
                        | "acceptEdits"
                        | "auto"
                        | "dontAsk"
                        | "bypassPermissions"
                )),
                "unsupported Claude operating mode"
            );
            if let Some(id) = resume {
                uuid::Uuid::parse_str(id)
                    .map_err(|_| anyhow::anyhow!("invalid Claude session ID"))?;
            }
            // Windows invokes .cmd/.bat launchers through cmd.exe. Only Claude
            // receives a remotely selected model on argv; other products use RPC.
            if cfg!(windows)
                && program
                    .path
                    .extension()
                    .and_then(OsStr::to_str)
                    .is_some_and(|ext| {
                        ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat")
                    })
            {
                ensure!(
                    model.is_none_or(|m| !m.is_empty()
                        && m.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"._-/:[],=".contains(&b))),
                    "model is invalid for a Windows batch launcher"
                );
            }
        }
        session::launch(program, provider, &cwd, resume, model, mode).await
    }

    /// Fork through the selected completed native turn, preserving the original thread.
    pub async fn start_fork(
        &self,
        provider: &str,
        cwd: &Path,
        source_session: &str,
        last_turn: &str,
    ) -> Result<Session> {
        ensure!(
            matches!(provider, "codex" | "muse") && !last_turn.is_empty(),
            "provider cannot fork at this checkpoint"
        );
        let index = self
            .providers
            .iter()
            .position(|p| p.id == provider && p.available)
            .ok_or_else(|| anyhow::anyhow!("provider is unavailable"))?;
        let cwd = std::fs::canonicalize(cwd)?;
        ensure!(cwd.is_dir(), "working directory must be a directory");
        session::launch_fork(
            self.programs[index].clone(),
            provider,
            &cwd,
            source_session,
            last_turn,
        )
    }
}

fn launchable(path: &Path) -> bool {
    if cfg!(windows) {
        return path.extension().and_then(OsStr::to_str).is_some_and(|ext| {
            ["exe", "com", "bat", "cmd"]
                .iter()
                .any(|s| s.eq_ignore_ascii_case(ext))
        });
    }
    true
}

fn resolve(command: &Path, paths: &OsStr, wrappers: Option<&Path>) -> Option<PathBuf> {
    let mut candidates = which::which_in_global(command.as_os_str(), Some(paths))
        .ok()?
        .filter(|p| launchable(p));
    let first = candidates.next()?;
    if first
        .parent()
        .is_some_and(|parent| Some(parent) == wrappers)
    {
        // The dotfiles install all wrappers independently of the vendor programs.
        // Their agent-exec resolves the next binary with the same basename.
        let basename = first.file_name()?;
        which::which_in_global(basename, Some(paths))
            .ok()?
            .find(|p| p.parent() != wrappers && launchable(p))?;
    }
    Some(first)
}

fn discovery_path(inherited: OsString, home: Option<&Path>) -> OsString {
    let mut paths: Vec<_> = std::env::split_paths(&inherited)
        .filter(|path| path.is_absolute())
        .collect();
    if let Some(home) = home {
        for location in [
            ".local/share/agent-bin",
            ".local/bin",
            ".local/share/mise/shims",
            ".bun/bin",
            ".cargo/bin",
        ] {
            let candidate = home.join(location);
            if !paths.contains(&candidate) {
                paths.push(candidate);
            }
        }
        #[cfg(windows)]
        paths.push(home.join(".grok").join("bin"));
    }
    #[cfg(windows)]
    {
        if let Some(local) = dirs::data_local_dir() {
            paths.extend([
                local.join("cursor-agent"),
                local.join("Programs").join("muse"),
            ]);
        }
        if let Some(roaming) = dirs::data_dir() {
            paths.push(roaming.join("npm"));
        }
    }
    #[cfg(target_os = "macos")]
    paths.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].map(PathBuf::from));
    std::env::join_paths(paths).unwrap_or(inherited)
}

pub struct Session {
    pub commands: mpsc::Sender<Command>,
    pub events: mpsc::Receiver<Event>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum Command {
    Prompt {
        text: String,
    },
    Input {
        parts: Vec<Input>,
    },
    Control {
        id: String,
        action: agent_chat_core::ControlAction,
    },
    Steer {
        id: String,
        expected_turn: String,
        parts: Vec<Input>,
    },
    Cancel,
    Decide {
        request_id: String,
        option_id: String,
    },
    Reply {
        request_id: String,
        text: String,
    },
    Close,
}

/// Files and project paths resolved by the host in the owning workspace.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum Input {
    Text { text: String },
    File { path: PathBuf, mime: String },
    Resource { path: PathBuf },
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub enum CommandKind {
    Prompt,
    Control,
    Cancel,
    Decide,
    Close,
}

impl Command {
    fn kind(&self) -> CommandKind {
        match self {
            Self::Prompt { .. } | Self::Input { .. } => CommandKind::Prompt,
            Self::Steer { .. } | Self::Control { .. } => CommandKind::Control,
            Self::Cancel => CommandKind::Cancel,
            Self::Decide { .. } | Self::Reply { .. } => CommandKind::Decide,
            Self::Close => CommandKind::Close,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum Event {
    /// Account-wide change hint. The host re-reads the allowance for its signed-in account.
    UsageChanged,
    Rich {
        event: agent_chat_core::ChatEvent,
    },
    ControlResult {
        id: String,
        error: Option<String>,
    },
    Ready {
        session_id: String,
    },
    Capabilities {
        models: Vec<String>,
        modes: Vec<String>,
    },
    Text {
        text: String,
    },
    Tool {
        title: String,
        detail: String,
    },
    Request {
        #[serde(default)]
        kind: agent_chat_core::RequestKind,
        request_id: String,
        title: String,
        options: Vec<Choice>,
        accepts_text: bool,
        max_reply_chars: Option<u32>,
    },
    RequestWithdrawn {
        request_id: String,
    },
    Done,
    Error {
        message: String,
    },
    ConnectionLost {
        message: String,
    },
    CommandRejected {
        command: CommandKind,
        message: String,
    },
    Closed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Choice {
    pub id: String,
    pub label: String,
}
