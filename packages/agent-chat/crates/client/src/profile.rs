//! Bootstrap paths and private, credential-free window restoration.
use agent_chat_protocol::{ChatId, Draft};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};

#[derive(Debug, Clone)]
pub struct ClientProfile {
    pub(crate) root: PathBuf,
    suffix: Option<String>,
}

impl ClientProfile {
    pub fn production() -> Result<Self, String> {
        Ok(Self {
            root: dirs::data_local_dir()
                .ok_or("Cannot locate Agent Chat application data.")?
                .join("agent-chat"),
            suffix: None,
        })
    }
    pub fn isolated(directory: &Path) -> Result<Self, String> {
        if !directory.is_absolute() {
            return Err("AgentChatProfileRoot must be an absolute directory.".into());
        }
        let root = directory
            .canonicalize()
            .map_err(|e| format!("Cannot locate AgentChatProfileRoot: {e}"))?;
        if !root.is_dir() {
            return Err("AgentChatProfileRoot is not a directory.".into());
        }
        let digest = hex::encode(Sha256::digest(root.as_os_str().as_encoded_bytes()));
        Ok(Self {
            root,
            suffix: Some(digest[..16].to_owned()),
        })
    }
    #[cfg(any(target_vendor = "apple", target_os = "windows"))]
    pub(crate) fn credential_service(&self) -> String {
        self.suffix.as_ref().map_or_else(
            || "com.shepherdjerred.agentchat".into(),
            |s| format!("com.shepherdjerred.agentchat.dev.{s}"),
        )
    }
    #[cfg(target_os = "macos")]
    pub(crate) fn launch_agent(&self) -> Result<(String, PathBuf), String> {
        let base = "com.shepherdjerred.agentchat.host";
        let (label, dir) = if let Some(s) = &self.suffix {
            (format!("{base}.dev.{s}"), self.root.join("LaunchAgents"))
        } else {
            (
                base.into(),
                dirs::home_dir()
                    .ok_or("Cannot locate LaunchAgents.")?
                    .join("Library/LaunchAgents"),
            )
        };
        let path = dir.join(format!("{label}.plist"));
        Ok((label, path))
    }
    pub fn development_scope(&self) -> Option<&str> {
        self.suffix.as_deref()
    }
    /// Profile-local Windows frame geometry, independent of the selected host.
    #[cfg(windows)]
    pub fn window_placement_path(&self) -> PathBuf {
        self.root.join("client").join("window-placement.json")
    }
    pub(crate) fn forget_window(&self, host: &HostIdentity) -> Result<(), String> {
        let (directory, _lock) = self.lock_window()?;
        if self
            .saved_window()?
            .as_ref()
            .is_some_and(|w| &w.host == host)
        {
            fs::remove_file(directory.join("window.json")).map_err(|e| e.to_string())?;
            #[cfg(unix)]
            fs::File::open(directory)
                .and_then(|f| f.sync_all())
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }
    pub fn saved_window(&self) -> Result<Option<SavedWindow>, String> {
        let path = self.root.join("client/window.json");
        match fs::read(path) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map(Some)
                .map_err(|e| format!("Cannot restore the saved Agent Chat window: {e}")),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
            Err(e) => Err(format!("Cannot open the saved Agent Chat window: {e}")),
        }
    }
    fn lock_window(&self) -> Result<(PathBuf, fs::File), String> {
        let directory = self.root.join("client");
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(&directory).map_err(|e| e.to_string())?;
        let mut options = fs::OpenOptions::new();
        options.read(true).write(true).create(true).truncate(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let lock = options
            .open(directory.join("window.lock"))
            .map_err(|e| e.to_string())?;
        lock.lock().map_err(|e| e.to_string())?;
        Ok((directory, lock))
    }
    pub fn save_window(&self, window: &SavedWindow) -> Result<(), String> {
        let (directory, _lock) = self.lock_window()?;
        let mut file = tempfile::NamedTempFile::new_in(&directory).map_err(|e| e.to_string())?;
        serde_json::to_writer(file.as_file_mut(), window).map_err(|e| e.to_string())?;
        file.flush()
            .and_then(|()| file.as_file().sync_all())
            .map_err(|e| e.to_string())?;
        file.persist(directory.join("window.json"))
            .map_err(|e| e.to_string())?;
        #[cfg(unix)]
        fs::File::open(directory)
            .and_then(|f| f.sync_all())
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum HostIdentity {
    Local {
        certificate_sha256: String,
    },
    Paired {
        url: String,
        certificate_sha256: String,
    },
}

impl HostIdentity {
    pub(crate) fn fingerprint(&self) -> &str {
        match self {
            Self::Local { certificate_sha256 }
            | Self::Paired {
                certificate_sha256, ..
            } => certificate_sha256,
        }
    }
}

/// TextKit offsets are relative to a stable event, so later transcript output
/// and a differently sized window do not shift the saved reading position.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ReadingPosition {
    #[default]
    Latest,
    Event {
        sequence: u64,
        utf16_offset: usize,
        vertical_offset: f64,
    },
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct SavedWindow {
    pub host: HostIdentity,
    pub chat: Option<ChatId>,
    pub reading: ReadingPosition,
    /// Present only for a local edit whose persistence has not been acknowledged.
    pub unsaved: Option<Draft>,
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn private_checkpoint_is_scoped_and_only_forgotten_for_matching_host() -> Result<(), String> {
        let first = tempfile::tempdir().map_err(|e| e.to_string())?;
        let second = tempfile::tempdir().map_err(|e| e.to_string())?;
        let profile = ClientProfile::isolated(first.path())?;
        assert_ne!(
            profile.development_scope(),
            ClientProfile::isolated(second.path())?.development_scope()
        );
        assert_eq!(
            profile.development_scope(),
            ClientProfile::isolated(&first.path().join("."))?.development_scope()
        );
        let saved = SavedWindow {
            host: HostIdentity::Local {
                certificate_sha256: "1".repeat(64),
            },
            chat: Some(ChatId("thread".into())),
            reading: ReadingPosition::Event {
                sequence: 3,
                utf16_offset: 24,
                vertical_offset: -3.5,
            },
            unsaved: Some(Draft {
                text: "Unsaved draft".into(),
                parts: vec![],
            }),
        };
        profile.save_window(&saved)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(first.path().join("client/window.json"))
                .map_err(|e| e.to_string())?
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        let other = HostIdentity::Local {
            certificate_sha256: "2".repeat(64),
        };
        profile.forget_window(&other)?;
        assert_eq!(profile.saved_window()?, Some(saved.clone()));
        profile.forget_window(&saved.host)?;
        assert!(profile.saved_window()?.is_none());
        Ok(())
    }
}
