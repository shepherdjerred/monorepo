use super::{BINARIES, Config, Installed, Layout};
use anyhow::{Context, Result, ensure};
use serde_json::json;
use std::{
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

pub(super) fn path(path: &Path) -> Result<String> {
    let value = path.to_str().context("Windows shell path is not Unicode")?;
    if let Some(share) = value.strip_prefix(r"\\?\UNC\") {
        return Ok(format!(r"\\{share}"));
    }
    Ok(value.strip_prefix(r"\\?\").unwrap_or(value).to_string())
}
fn powershell() -> Result<Command> {
    let system = std::env::var_os("SystemRoot").context("Windows SystemRoot is missing")?;
    let home = Path::new(&system).join(r"System32\WindowsPowerShell\v1.0");
    let mut command = Command::new(home.join("powershell.exe"));
    // PowerShell 7 can pass module paths whose manifests require a newer
    // engine. Installer scripts only use the Windows PowerShell inbox modules.
    command
        .args(["-NoLogo", "-NoProfile", "-NonInteractive"])
        .env("PSModulePath", home.join("Modules"))
        .creation_flags(0x0800_0000);
    Ok(command)
}
pub(super) fn verify_signature(exe: &Path) -> Result<()> {
    let expected = super::PUBLISHER;
    let target = path(exe)?;
    let metadata = std::fs::metadata(exe)
        .with_context(|| format!("cannot open Authenticode verification target {target}"))?;
    ensure!(
        metadata.is_file(),
        "Authenticode verification target is not a file: {target}"
    );
    // Keep the same verification policy as the release signer. Pass the
    // target as data and execute the embedded verifier directly: a Windows
    // PowerShell process cannot read a .ps1 held open by NamedTempFile.
    const VERIFY: &str = concat!(
        "$ErrorActionPreference = 'Stop'\ntry {\n & {\n",
        include_str!("../../../../../native-release/windows/verify-signature.ps1"),
        "\n } -Path $env:AGENT_CHAT_VERIFY_PATH -Publisher $env:AGENT_CHAT_VERIFY_PUBLISHER\n",
        "} catch {\n",
        " $detail = Get-AuthenticodeSignature -LiteralPath $env:AGENT_CHAT_VERIFY_PATH\n",
        " [Console]::Error.WriteLine(('Status={0}, publisher={1}, timestamp={2}. {3}' -f $detail.Status, $detail.SignerCertificate.Subject, ($null -ne $detail.TimeStamperCertificate), $_.Exception.Message))\n",
        " exit 1\n}\n"
    );
    let output = powershell()?
        .args(["-Command", VERIFY])
        .env("AGENT_CHAT_VERIFY_PATH", &target)
        .env("AGENT_CHAT_VERIFY_PUBLISHER", expected)
        .stdin(Stdio::null())
        .output()
        .with_context(|| format!("launch Authenticode verification for {target}"))?;
    ensure!(
        output.status.success(),
        "Authenticode verification failed for {target} (expected {expected}): {}",
        String::from_utf8_lossy(&output.stderr).trim()
    );
    Ok(())
}
pub(super) fn script(script: &Path, exe: &Path) -> Result<()> {
    crate::run(powershell()?.args([
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        &path(script)?,
        "-Path",
        &path(exe)?,
        "-Publisher",
        super::PUBLISHER,
    ]))
}

/// Quote a single argv value for CommandLineToArgvW. File names cannot contain
/// double quotes. Doubling terminal slashes preserves directory roots.
fn argument(pathname: &Path) -> Result<String> {
    let value = path(pathname)?;
    ensure!(!value.contains('"'), "invalid Windows file name");
    let trailing = value.chars().rev().take_while(|c| *c == '\\').count();
    Ok(format!("\"{value}{}\"", "\\".repeat(trailing)))
}
fn arguments(host: &Path, release: &Path, config: &Config) -> Result<String> {
    let mut args = vec![
        "--state-dir".into(),
        argument(host)?,
        "--worker-executable".into(),
        argument(&release.join(BINARIES[2]))?,
    ];
    for project in &config.projects {
        args.extend(["--project".into(), argument(project)?]);
    }
    if let Some(providers) = &config.providers {
        args.extend(["--providers".into(), argument(providers)?]);
    }
    Ok(args.join(" "))
}
pub(super) fn apply(
    layout: &Layout,
    action: &str,
    target: &Installed,
    old: Option<&Installed>,
) -> Result<String> {
    let release = layout.release(&target.current)?;
    let other: Option<PathBuf> = old.map(|v| layout.release(&v.current)).transpose()?;
    let info = json!({
        "action":action,"task":layout.task,"owner":format!("org.agentchat.coordinator.{}",layout.tag),
        "release":path(&release)?, "hostExe":path(&release.join(BINARIES[1]))?, "gui":path(&release.join(BINARIES[0]))?,
        "arguments":arguments(&layout.host(), &release, &target.config)?,
        "guiArgs":if layout.dev { format!("--profile-root {}",argument(&layout.root)?) } else {String::new()},
        "oldExe":other.as_ref().map(|dir| path(&dir.join(BINARIES[1]))).transpose()?,
        "oldGui":other.as_ref().map(|dir| path(&dir.join(BINARIES[0]))).transpose()?,
        "bin":path(&layout.runtime.join("bin"))?, "production":!layout.dev,
        "link":if layout.dev {format!("Agent Chat (Dev {})",layout.tag)} else {"Agent Chat".into()},
    });
    let output = powershell()?
        .args(["-Command", include_str!("integration.ps1")])
        .env("AGENT_CHAT_SETUP_INPUT", serde_json::to_string(&info)?)
        .stdin(Stdio::null())
        .output()?;
    ensure!(
        output.status.success(),
        "Windows shell integration ({action}) failed: {}",
        String::from_utf8_lossy(&output.stderr).trim()
    );
    Ok(String::from_utf8(output.stdout)?.trim().to_string())
}
pub(super) fn close(layout: &Layout, target: &Installed) -> Result<bool> {
    Ok(serde_json::from_str(&apply(
        layout, "close", target, None,
    )?)?)
}
pub(super) fn publish(
    layout: &Layout,
    target: &Installed,
    previous: Option<&Installed>,
) -> Result<()> {
    if !layout.dev {
        let bin = layout.runtime.join("bin");
        std::fs::create_dir_all(&bin)?;
        let shim = bin.join(BINARIES[3]);
        if !shim.try_exists()? {
            let mut temp = tempfile::NamedTempFile::new_in(&bin)?;
            let mut executable =
                std::fs::File::open(layout.release(&target.current)?.join(BINARIES[4]))?;
            std::io::copy(&mut executable, temp.as_file_mut())?;
            temp.as_file().sync_all()?;
            temp.persist_noclobber(shim)?;
        }
    }
    apply(layout, "integration", target, previous)?;
    Ok(())
}
pub(super) fn open_gui(layout: &Layout, target: &Installed) -> Result<()> {
    apply(layout, "open", target, None)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn child_uses_its_own_authenticode_module() -> Result<()> {
        let mut shell = powershell()?;
        let modules = Path::new(shell.get_program())
            .parent()
            .context("missing Windows PowerShell directory")?
            .join("Modules");
        let inherited = shell
            .get_envs()
            .find(|(name, _)| *name == "PSModulePath")
            .and_then(|(_, value)| value);
        assert_eq!(inherited, Some(modules.as_os_str()));
        let output = shell
            .args([
                "-Command",
                "$ErrorActionPreference = 'Stop'; (Get-Command Get-AuthenticodeSignature).Module.Path",
            ])
            .output()?;
        ensure!(
            output.status.success(),
            "could not load the Authenticode module: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let path = String::from_utf8(output.stdout)?;
        assert!(Path::new(path.trim()).starts_with(modules));
        Ok(())
    }
}
