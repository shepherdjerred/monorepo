use super::*;
use crate::store::digest;
use anyhow::bail;
use nix::unistd::Uid;
use std::{
    ffi::OsString,
    os::unix::fs::{DirBuilderExt, MetadataExt},
};
use tokio::{net::UnixStream, process::Command};
fn secure_dir(path: &Path) -> Result<()> {
    match fs::DirBuilder::new().mode(0o700).create(path) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e.into()),
    }
    let meta = fs::symlink_metadata(path)?;
    ensure!(
        meta.file_type().is_dir()
            && meta.uid() == Uid::effective().as_raw()
            && meta.mode() & 0o077 == 0,
        "worker directory must be owned by this user and private"
    );
    Ok(())
}

impl Jobs {
    pub(in crate::workers) fn new(state: &Path, providers: Option<PathBuf>) -> Result<Self> {
        let state = state.canonicalize()?;
        secure_dir(&state)?;
        let namespace = digest(state.as_os_str().as_encoded_bytes())[..16].to_owned();
        let directory = state.join("workers");
        secure_dir(&directory)?;
        let sockets = crate::notifications::socket_dir(&state)?;
        Ok(Self {
            state,
            directory,
            sockets,
            namespace,
            providers,
        })
    }

    pub(in crate::workers) fn socket(&self, id: &ChatId) -> PathBuf {
        self.sockets.join(format!("{}.sock", id.0))
    }

    pub(super) fn job_file(&self, id: &ChatId) -> PathBuf {
        self.directory.join(format!("{}.plist", id.0))
    }
    fn label(&self, id: &ChatId) -> String {
        format!("org.agentchat.worker.{}.{}", self.namespace, id.0)
    }
    fn domain(&self) -> String {
        format!("gui/{}", Uid::effective())
    }
    fn service(&self, id: &ChatId) -> String {
        format!("{}/{}", self.domain(), self.label(id))
    }

    pub(in crate::workers) async fn connect(&self, id: &ChatId) -> Result<UnixStream> {
        let stream = UnixStream::connect(self.socket(id)).await?;
        ensure!(
            stream.peer_cred()?.uid() == Uid::effective().as_raw(),
            "worker user does not match"
        );
        Ok(stream)
    }
    async fn registered(&self, id: &ChatId) -> Result<bool> {
        let out = Command::new("/bin/launchctl")
            .args(["print", &self.service(id)])
            .output()
            .await?;
        if out.status.success() {
            return Ok(true);
        }
        let detail = String::from_utf8_lossy(&out.stderr);
        if matches!(out.status.code(), Some(3 | 113)) || detail.contains("Could not find service") {
            return Ok(false);
        }
        bail!("could not inspect chat launchd service: {detail}")
    }
    pub(in crate::workers) async fn unload(&self, id: &ChatId) -> Result<()> {
        if self.registered(id).await? {
            let out = Command::new("/bin/launchctl")
                .args(["bootout", &self.service(id)])
                .output()
                .await?;
            ensure!(
                out.status.success() || !self.registered(id).await?,
                "unable to unload chat worker: {}",
                String::from_utf8_lossy(&out.stderr)
            );
        }
        // A bootout request can complete while launchd still has the former
        // process or label. Do not bind a replacement over either owner.
        let deadline = tokio::time::Instant::now() + Duration::from_secs(8);
        while self.registered(id).await? || self.try_owner(id)?.is_none() {
            ensure!(
                tokio::time::Instant::now() < deadline,
                "chat worker did not relinquish ownership"
            );
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        Ok(())
    }
    pub(in crate::workers) async fn launch(&self, id: &ChatId, pin: &Pin) -> Result<()> {
        ensure!(
            Build::at(&pin.executable)?.id == pin.build_id,
            "the selected worker executable no longer matches its pinned build"
        );
        if self.registered(id).await? {
            let out = Command::new("/bin/launchctl")
                .args(["kickstart", &self.service(id)])
                .output()
                .await?;
            ensure!(
                out.status.success(),
                "could not start registered worker: {}",
                String::from_utf8_lossy(&out.stderr)
            );
            return Ok(());
        }
        let mut args = vec![
            pin.executable.as_os_str().to_owned(),
            OsString::from("--state-dir"),
            self.state.as_os_str().to_owned(),
            OsString::from("--worker-chat"),
            OsString::from(&id.0),
        ];
        if let Some(p) = &self.providers {
            args.push("--providers".into());
            args.push(p.as_os_str().to_owned());
        }
        let args = args
            .iter()
            .map(|a| a.to_str().context("worker launch argument is not UTF-8"))
            .collect::<Result<Vec<_>>>()?;
        let mut plist = serde_json::json!({"Label":self.label(id),"ProgramArguments":args,"RunAtLoad":true,"KeepAlive":{"SuccessfulExit":false},"ThrottleInterval":2,"ProcessType":"Background"});
        if let Some(path) = std::env::var_os("PATH") {
            plist["EnvironmentVariables"] =
                serde_json::json!({"PATH":path.to_str().context("PATH is not UTF-8")?});
        }
        let temp = tempfile::NamedTempFile::new_in(&self.directory)?;
        serde_json::to_writer(temp.as_file(), &plist)?;
        let out = Command::new("/usr/bin/plutil")
            .args(["-convert", "xml1"])
            .arg(temp.path())
            .output()
            .await?;
        ensure!(out.status.success(), "could not serialize launchd job");
        temp.persist(self.job_file(id))?;
        let out = Command::new("/bin/launchctl")
            .arg("bootstrap")
            .arg(self.domain())
            .arg(self.job_file(id))
            .output()
            .await?;
        ensure!(
            out.status.success(),
            "could not register chat worker: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        Ok(())
    }
    pub(in crate::workers) async fn stop_all(&self) -> Result<()> {
        for id in self.assigned()? {
            self.unload(&id).await?;
            let _ = fs::remove_file(self.socket(&id));
        }
        // A killed coordinator leaves its notification socket on disk. Only
        // acquire its real owner lock before removing that endpoint, as a
        // replacement coordinator can bind here at any time.
        if let Ok(_owner) = crate::identity::StateDir::acquire(&self.state) {
            use std::os::unix::fs::FileTypeExt;
            let endpoint = self.sockets.join("changes.sock");
            match fs::symlink_metadata(&endpoint) {
                Ok(meta) if meta.file_type().is_socket() => fs::remove_file(endpoint)?,
                Ok(_) => bail!("unexpected object at the worker notification endpoint"),
                Err(e) if e.kind() == io::ErrorKind::NotFound => (),
                Err(e) => return Err(e.into()),
            }
            let _ = fs::remove_dir(&self.sockets);
        }
        Ok(())
    }
    pub(in crate::workers) fn socket_cleanup(&self, id: &ChatId) {
        let _ = fs::remove_file(self.socket(id));
    }
}
