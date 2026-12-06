use anyhow::{Context, Result, ensure};
use std::path::{Path, PathBuf};
use std::process::Command;

use agent_chat_protocol::WorkspaceMode;

pub(crate) const SCRATCH_PROJECT_PREFIX: &str = "scratch:";

fn git(project: &Path) -> Command {
    let mut command = Command::new("git");
    command.current_dir(project);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

pub(crate) fn prepare_scratch(root: &Path, folder: &Path) -> Result<PathBuf> {
    #[cfg(windows)]
    let (_root, _folder) = (
        crate::identity::open_private(root)?,
        crate::identity::open_private(folder)?,
    );
    #[cfg(not(windows))]
    for path in [root, folder] {
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        if let Err(err) = builder.create(path)
            && err.kind() != std::io::ErrorKind::AlreadyExists
        {
            return Err(err.into());
        }
        let metadata = std::fs::symlink_metadata(path)?;
        ensure!(
            metadata.is_dir(),
            "scratch path must be a private directory"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            ensure!(
                metadata.permissions().mode() & 0o077 == 0,
                "scratch directory must have mode 0700"
            );
        }
    }
    Ok(folder.to_owned())
}

pub(crate) fn project_root(path: &Path) -> Result<PathBuf> {
    let path = path
        .canonicalize()
        .with_context(|| format!("opening project {}", path.display()))?;
    ensure!(
        path.is_dir() && path.parent().is_some(),
        "select a project directory below the volume root"
    );
    Ok(path)
}

/// Provisioning may resume after a process exit between git and SQLite commit.
/// Only a worktree still registered to the selected repository is reused.
pub(crate) fn provision(project: &Path, directory: &Path, mode: &WorkspaceMode) -> Result<PathBuf> {
    if matches!(mode, WorkspaceMode::Existing) {
        return Ok(project.to_owned());
    }
    if directory.exists() {
        let output = git(project)
            .args(["worktree", "list", "--porcelain", "-z"])
            .output()?;
        ensure!(output.status.success(), "could not list project worktrees");
        for field in output.stdout.split(|b| *b == 0) {
            if let Some(path) = field.strip_prefix(b"worktree ") {
                let registered = Path::new(std::str::from_utf8(path)?);
                if registered.canonicalize().ok().as_deref()
                    == Some(directory.canonicalize()?.as_path())
                {
                    return Ok(directory.to_owned());
                }
            }
        }
        anyhow::bail!("chat workspace already exists and is not registered to this project");
    }
    let parent = directory.parent().context("missing worktree parent")?;
    std::fs::create_dir_all(parent)?;
    let output = git(project)
        .args(["worktree", "add", "--detach", "--"])
        .arg(directory)
        .arg("HEAD")
        .output()?;
    ensure!(
        output.status.success(),
        "creating worktree failed: {}",
        String::from_utf8_lossy(&output.stderr).trim()
    );
    Ok(directory.to_owned())
}
