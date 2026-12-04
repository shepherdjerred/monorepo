use anyhow::{Context, Result, ensure};
use std::path::{Path, PathBuf};
use std::process::Command;

use agent_chat_protocol::WorkspaceMode;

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
        let output = Command::new("git")
            .current_dir(project)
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
    let output = Command::new("git")
        .current_dir(project)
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
