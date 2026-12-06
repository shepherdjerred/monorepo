use super::Paths;
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

#[derive(Serialize, Deserialize)]
pub(super) struct Config {
    projects: Vec<PathBuf>,
    providers: Option<PathBuf>,
    #[serde(default)]
    listen: Option<std::net::SocketAddr>,
    search_path: String,
}

impl Config {
    pub(super) fn save(&self, paths: &Paths) -> Result<()> {
        super::atomic_write(
            &paths.runtime.join("service.json"),
            &serde_json::to_vec(self)?,
        )?;
        let first = paths.runtime.join("initial-config.json");
        if first.try_exists()? {
            fs::remove_file(first)?;
        }
        Ok(())
    }
    pub(super) fn inherit(
        &mut self,
        providers: Option<&Path>,
        listen: Option<std::net::SocketAddr>,
    ) {
        if self.providers.is_none() {
            self.providers = providers.map(Path::to_owned);
        }
        self.listen = listen;
    }
    pub(super) fn load(
        paths: &Paths,
        projects: &[PathBuf],
        providers: Option<&Path>,
    ) -> Result<Self> {
        let mut file = paths.runtime.join("service.json");
        if !file.try_exists()? && paths.runtime.join("current").is_symlink() {
            file = paths.runtime.join("initial-config.json");
        }
        let mut config: Self = match fs::read(file) {
            Ok(bytes) => serde_json::from_slice(&bytes)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let path = std::env::var_os("PATH").context("no executable search path")?;
                let path =
                    std::env::join_paths(std::env::split_paths(&path).filter(|p| p.is_absolute()))?;
                Self {
                    projects: Vec::new(),
                    providers: None,
                    listen: None,
                    search_path: path
                        .into_string()
                        .map_err(|_| anyhow::anyhow!("PATH must contain UTF-8 paths"))?,
                }
            }
            Err(e) => return Err(e.into()),
        };
        if !projects.is_empty() {
            config.projects = projects
                .iter()
                .map(fs::canonicalize)
                .collect::<std::io::Result<_>>()?;
        }
        if let Some(file) = providers {
            config.providers = Some(file.canonicalize()?);
        }
        Ok(config)
    }

    pub(super) fn plist(&self, paths: &Paths) -> Result<String> {
        let path = |p: &Path| {
            p.to_str()
                .context("LaunchAgent paths must be UTF-8")
                .map(escape)
        };
        let current = paths.runtime.join("current");
        let mut args = vec![
            path(&current.join("agent-chat-host"))?,
            "--state-dir".into(),
            path(&paths.host)?,
            "--worker-executable".into(),
            path(&current.join("agent-chat-worker"))?,
        ];
        for p in &self.projects {
            args.extend(["--project".into(), path(p)?]);
        }
        if let Some(p) = &self.providers {
            args.extend(["--providers".into(), path(p)?]);
        }
        if let Some(address) = self.listen {
            args.extend(["--listen".into(), address.to_string()]);
        }
        let args = args
            .iter()
            .map(|arg| format!("<string>{arg}</string>"))
            .collect::<String>();
        Ok(format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>{}</string>
<key>ProgramArguments</key><array>{args}</array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
<key>AbandonProcessGroup</key><true/>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>{}</string></dict>
<key>StandardErrorPath</key><string>{}</string>
</dict></plist>"#,
            paths.label,
            escape(&self.search_path),
            path(&paths.runtime.join("coordinator.log"))?
        ))
    }
}

fn escape(v: &str) -> String {
    v.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

pub(super) struct Service<'a> {
    paths: &'a Paths,
    domain: String,
    target: String,
}

impl<'a> Service<'a> {
    pub(super) fn domain(&self) -> &str {
        &self.domain
    }
    pub(super) fn new(paths: &'a Paths) -> Result<Self> {
        let output = Command::new("/usr/bin/id").arg("-u").output()?;
        ensure!(output.status.success(), "could not identify user");
        let uid: u32 = std::str::from_utf8(&output.stdout)?.trim().parse()?;
        let domain = format!("gui/{uid}");
        let target = format!("{domain}/{}", paths.label);
        Ok(Self {
            paths,
            domain,
            target,
        })
    }
    pub(super) fn loaded(&self) -> Result<bool> {
        let result = Command::new("/bin/launchctl")
            .args(["print", &self.target])
            .output()?;
        if result.status.success() {
            let output = std::str::from_utf8(&result.stdout)?;
            let path = self.paths.plist.to_str().context("invalid plist path")?;
            ensure!(
                output
                    .lines()
                    .any(|l| l.trim().strip_prefix("path = ") == Some(path)),
                "launchd label {} already belongs to another registration",
                self.target
            );
            Ok(true)
        } else if matches!(result.status.code(), Some(3 | 113))
            || String::from_utf8_lossy(&result.stderr).contains("Could not find service")
        {
            Ok(false)
        } else {
            bail!(
                "launchctl could not inspect {}: {}",
                self.target,
                String::from_utf8_lossy(&result.stderr).trim()
            )
        }
    }
    pub(super) fn unload(&self) -> Result<()> {
        if self.loaded()? {
            crate::run(Command::new("/bin/launchctl").args(["bootout", &self.target]))?;
        }
        Ok(())
    }
    pub(super) fn start(&self, plist: &str) -> Result<()> {
        if self.loaded()? && fs::read(&self.paths.plist)? != plist.as_bytes() {
            self.unload()?;
        }
        super::atomic_write(&self.paths.plist, plist.as_bytes())?;
        if self.loaded()? {
            crate::run(Command::new("/bin/launchctl").args(["kickstart", "-k", &self.target]))
        } else {
            crate::run(
                Command::new("/bin/launchctl")
                    .args(["bootstrap", &self.domain])
                    .arg(&self.paths.plist),
            )
        }
    }
}
