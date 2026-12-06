//! Build and install native desktop releases with a local execution host.
use anyhow::{Context, Result, ensure};
use clap::{Args, Parser, Subcommand};
use std::{
    ffi::OsString,
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

#[cfg(target_os = "macos")]
mod update;
#[cfg(windows)]
mod windows;
// The payload is platform-independent. Exercise its bounds and checksums on
// every developer host, including the Authenticode certificate-table layout.
#[cfg(all(test, not(windows)))]
#[path = "windows/archive.rs"]
mod windows_payload;

#[derive(Parser)]
#[command(about = "Package and update Agent Chat")]
struct Options {
    #[command(subcommand)]
    command: Operation,
}

#[derive(Subcommand)]
enum Operation {
    /// Build a signed GUI bundle containing the coordinator and the session worker.
    Macos(Package),
    #[cfg(windows)]
    /// Build a standalone per-user Windows installer.
    Windows(windows::Package),
    #[cfg(windows)]
    /// Restore the previous compatible installed release.
    Rollback(windows::Profile),
    #[cfg(windows)]
    /// Stop an idle, isolated developer installation.
    Stop(windows::DevProfile),
    #[cfg(target_os = "macos")]
    /// Install a release and verify coordinator and session continuity.
    Update(update::Options),
    #[cfg(target_os = "macos")]
    /// Restore the previous compatible installed release.
    Rollback(update::Profile),
    #[cfg(target_os = "macos")]
    /// Unload the coordinator in a disposable development profile.
    Stop(update::DevProfile),
}

#[derive(Args)]
struct Package {
    /// Destination directory, which must not already exist.
    #[arg(long)]
    out: PathBuf,
    /// Apple signing identity. Defaults to ad hoc signing.
    #[arg(long)]
    sign: Option<String>,
}

fn run(command: &mut Command) -> Result<()> {
    let program = command.get_program().to_owned();
    let status = command
        .status()
        .with_context(|| format!("launch {program:?}"))?;
    ensure!(status.success(), "{program:?} exited with {status}");
    Ok(())
}

fn cargo(root: &Path) -> Command {
    let mut command =
        Command::new(std::env::var_os("CARGO").unwrap_or_else(|| OsString::from("cargo")));
    command.current_dir(root);
    command
}

fn binary(command: &mut Command, target: &str) -> Result<PathBuf> {
    build_binaries(command)?
        .remove(target)
        .with_context(|| format!("Cargo returned no {target} executable"))
}

fn build_binaries(command: &mut Command) -> Result<std::collections::BTreeMap<String, PathBuf>> {
    let output = command.stderr(Stdio::inherit()).output()?;
    ensure!(
        output.status.success(),
        "Cargo build exited with {}",
        output.status
    );
    let mut binaries = std::collections::BTreeMap::new();
    for line in output
        .stdout
        .split(|b| *b == b'\n')
        .filter(|line| !line.is_empty())
    {
        let message: serde_json::Value = serde_json::from_slice(line)?;
        if message["reason"] == "compiler-artifact"
            && message["target"]["kind"]
                .as_array()
                .is_some_and(|kinds| kinds.iter().any(|kind| kind == "bin"))
            && let Some(name) = message["target"]["name"].as_str()
            && let Some(path) = message["executable"].as_str()
        {
            binaries.insert(name.to_owned(), PathBuf::from(path));
        }
    }
    Ok(binaries)
}

fn sign(path: &Path, identity: Option<&str>) -> Result<()> {
    let mut cmd = Command::new("codesign");
    cmd.args(["--force", "--sign", identity.unwrap_or("-")]);
    if identity.is_some() {
        cmd.args(["--options", "runtime", "--timestamp"]);
    }
    run(cmd.arg(path))
}

fn main() -> Result<()> {
    #[cfg(windows)]
    if windows::install_if_bundled()? {
        return Ok(());
    }
    match Options::parse().command {
        Operation::Macos(package) => package_bundle(&package),
        #[cfg(windows)]
        Operation::Windows(options) => windows::package(&options),
        #[cfg(windows)]
        Operation::Rollback(options) => windows::rollback(&options),
        #[cfg(windows)]
        Operation::Stop(options) => windows::stop(&options),
        #[cfg(target_os = "macos")]
        Operation::Update(options) => update::install(options),
        #[cfg(target_os = "macos")]
        Operation::Rollback(profile) => update::rollback(profile),
        #[cfg(target_os = "macos")]
        Operation::Stop(profile) => update::stop(profile),
    }
}

fn package_bundle(options: &Package) -> Result<()> {
    ensure!(cfg!(target_os = "macos"), "macOS packaging requires macOS");
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let destination = std::path::absolute(&options.out)?;
    ensure!(
        !destination.exists(),
        "output already exists: {}",
        destination.display()
    );
    let parent = destination
        .parent()
        .context("output needs a parent directory")?;
    fs::create_dir_all(parent)?;
    let staging = tempfile::tempdir_in(parent)?;
    let output = staging.path().join("ready");
    let bundle = output.join("Agent Chat.app");
    let bin = bundle.join("Contents/MacOS");
    fs::create_dir_all(&bin)?;
    for (target, filename) in [
        ("agent-chat", "AgentChat"),
        ("agent-chat-host", "agent-chat-host"),
        ("agent-chatctl", "agent-chatctl"),
    ] {
        let executable = binary(
            cargo(&root).env("MACOSX_DEPLOYMENT_TARGET", "14.0").args([
                "build",
                "--release",
                "--locked",
                "--message-format=json-render-diagnostics",
                "-p",
                target,
                "--bin",
                target,
            ]),
            target,
        )?;
        fs::copy(executable, bin.join(filename)).with_context(|| format!("include {filename}"))?;
    }
    let plist = include_str!("../Info.plist").replace("@VERSION@", env!("CARGO_PKG_VERSION"));
    fs::write(bundle.join("Contents/Info.plist"), plist)?;
    // Both entry points share the Rust host binary. The coordinator starts an
    // immutable copy in worker mode, so a later release can replace its host.
    fs::copy(bin.join("agent-chat-host"), bin.join("agent-chat-worker"))?;
    sign(&bin.join("agent-chat-worker"), options.sign.as_deref())?;
    sign(&bin.join("agent-chatctl"), options.sign.as_deref())?;
    sign(&bin.join("agent-chat-host"), options.sign.as_deref())?;
    sign(&bundle, options.sign.as_deref())?;
    run(Command::new("codesign")
        .args(["--verify", "--deep", "--strict"])
        .arg(&bundle))?;
    fs::rename(output, &destination).context("publish completed package")?;
    println!("{}", destination.join("Agent Chat.app").display());
    Ok(())
}
