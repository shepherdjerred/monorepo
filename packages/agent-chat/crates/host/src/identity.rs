#[cfg(not(windows))]
use anyhow::ensure;
use anyhow::{Context, Result};
use axum_server::tls_rustls::RustlsConfig;
use fs2::FileExt;
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use tempfile::NamedTempFile;

use crate::store::{digest, random_id};

#[cfg(windows)]
mod windows_directory;
#[cfg(windows)]
pub(crate) use windows_directory::open_private;

pub(crate) fn private_json(path: &Path, value: &impl Serialize) -> Result<()> {
    let parent = path.parent().context("missing file parent")?;
    let mut file = NamedTempFile::new_in(parent)?;
    serde_json::to_writer(&mut file, value)?;
    file.flush()?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    Ok(())
}

pub(crate) struct StateDir {
    pub(crate) path: PathBuf,
    _lock: File,
    #[cfg(windows)]
    _directory: File,
}
impl StateDir {
    pub(crate) fn acquire(path: &Path) -> Result<Self> {
        #[cfg(windows)]
        let directory = windows_directory::open_private(path)?;
        #[cfg(not(windows))]
        if path.exists() {
            ensure!(
                fs::symlink_metadata(path)?.file_type().is_dir(),
                "state path must be a private directory"
            );
        } else {
            let mut builder = fs::DirBuilder::new();
            builder.recursive(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(0o700);
            }
            builder.create(path)?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            ensure!(
                fs::metadata(path)?.permissions().mode() & 0o077 == 0,
                "state directory {} must have mode 0700",
                path.display()
            );
        }
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(path.join("host.lock"))?;
        FileExt::try_lock_exclusive(&lock)
            .context("another Agent Chat host owns this state directory")?;
        Ok(Self {
            path: path.canonicalize()?,
            _lock: lock,
            #[cfg(windows)]
            _directory: directory,
        })
    }
}

#[derive(Serialize, Deserialize)]
struct Identity {
    certificate: Vec<u8>,
    key: Vec<u8>,
}

fn identity(dir: &Path) -> Result<Identity> {
    let file = dir.join("identity.json");
    let identity = match fs::read(&file) {
        Ok(bytes) => serde_json::from_slice(&bytes)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let pair = rcgen::generate_simple_self_signed(vec![
                "localhost".to_owned(),
                "127.0.0.1".to_owned(),
                "::1".to_owned(),
            ])?;
            let identity = Identity {
                certificate: pair.cert.der().to_vec(),
                key: pair.signing_key.serialize_der(),
            };
            private_json(&file, &identity)?;
            identity
        }
        Err(e) => return Err(e.into()),
    };
    Ok(identity)
}

pub(crate) fn fingerprint(dir: &Path) -> Result<String> {
    Ok(digest(identity(dir)?.certificate))
}

pub(crate) async fn tls_identity(dir: &Path) -> Result<(String, RustlsConfig)> {
    let identity = identity(dir)?;
    let fingerprint = digest(&identity.certificate);
    let config = RustlsConfig::from_der(vec![identity.certificate], identity.key).await?;
    Ok((fingerprint, config))
}

#[derive(Serialize)]
pub(crate) struct Discovery<'a> {
    pub(crate) url: String,
    pub(crate) certificate_sha256: &'a str,
    pub(crate) token: &'a str,
}

#[derive(Clone, Serialize)]
pub(crate) struct PairingInfo {
    pub(crate) code: String,
    pub(crate) certificate_sha256: String,
    pub(crate) port: u16,
}

pub(crate) struct Pairing {
    current: Option<(String, Instant)>,
    fingerprint: String,
    file: PathBuf,
}
impl Pairing {
    pub(crate) fn new(dir: &Path, fingerprint: String) -> Self {
        Self {
            current: None,
            fingerprint,
            file: dir.join("pairing.json"),
        }
    }
    pub(crate) fn issue(&mut self, port: u16) -> Result<PairingInfo> {
        let code = random_id().replace('-', "");
        let info = PairingInfo {
            code: code[..12].to_owned(),
            certificate_sha256: self.fingerprint.clone(),
            port,
        };
        private_json(&self.file, &info)?;
        self.current = Some((
            digest(&info.code),
            Instant::now() + Duration::from_secs(600),
        ));
        Ok(info)
    }
    pub(crate) fn consume(&mut self, code: &str) -> Result<bool> {
        let valid = self
            .current
            .as_ref()
            .is_some_and(|(hash, expires)| Instant::now() < *expires && *hash == digest(code));
        if valid {
            fs::remove_file(&self.file)?;
            self.current = None;
        }
        Ok(valid)
    }
}
