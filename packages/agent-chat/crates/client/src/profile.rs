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
    /// Copy a first-chat attachment into the profile so it survives closing
    /// the composer or losing access to the originally selected file.
    pub fn stage_first_attachment(
        &self,
        name: String,
        bytes: &[u8],
    ) -> Result<crate::StagedAttachment, String> {
        crate::upload::mime(bytes)?;
        let (directory, _lock) = self.lock_window()?;
        let mut staged = tempfile::Builder::new()
            .prefix("first-attachment-")
            .tempfile_in(directory)
            .map_err(|e| e.to_string())?;
        staged.write_all(bytes).map_err(|e| e.to_string())?;
        staged.as_file().sync_all().map_err(|e| e.to_string())?;
        let (_, path) = staged.keep().map_err(|e| e.to_string())?;
        Ok(crate::StagedAttachment { name, path })
    }

    /// Remove an app-owned staging file once no local draft refers to it.
    pub fn discard_first_attachment(
        &self,
        attachment: &crate::StagedAttachment,
    ) -> Result<(), String> {
        let (directory, _lock) = self.lock_window()?;
        let Some(name) = attachment.path.file_name() else {
            return Err("Missing staged attachment name.".into());
        };
        if attachment.path != directory.join(name)
            || !name.to_string_lossy().starts_with("first-attachment-")
        {
            return Err("Attachment is outside the profile staging directory.".into());
        }
        if self
            .first_prompt()?
            .is_some_and(|draft| draft.files.contains(attachment))
            || self
                .new_chat_draft()?
                .is_some_and(|draft| draft.files.contains(attachment))
        {
            return Ok(());
        }
        match fs::remove_file(&attachment.path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error.to_string()),
        }
    }

    /// Reserve an immutable first prompt and keep its attempt exclusive until
    /// the returned file is dropped. True means an earlier send may have arrived.
    /// None means another window is already sending this exact prompt.
    pub(crate) fn begin_first_prompt(
        &self,
        prompt: &crate::FirstPrompt,
    ) -> Result<Option<(bool, fs::File)>, String> {
        let (directory, _lock) = self.lock_window()?;
        let existing = self.first_prompt()?;
        if existing.as_ref().is_some_and(|existing| existing != prompt) {
            return Err("Another first message is awaiting confirmation in this profile.".into());
        }
        let attempt = Self::open_lock(&directory.join("first-send.lock"))?;
        match attempt.try_lock() {
            Ok(()) => {}
            Err(fs::TryLockError::WouldBlock) => return Ok(None),
            Err(fs::TryLockError::Error(error)) => return Err(error.to_string()),
        }
        if existing.is_none() {
            Self::write_client_json(&directory, "first-prompt.json", prompt)?;
        }
        Ok(Some((existing.is_some(), attempt)))
    }

    pub(crate) fn reject_first_prompt(
        &self,
        id: &agent_chat_protocol::CommandId,
    ) -> Result<(), String> {
        let (directory, _lock) = self.lock_window()?;
        if self
            .first_prompt()?
            .is_some_and(|prompt| &prompt.submission_id == id)
        {
            Self::write_client_json(
                &directory,
                "first-prompt.json",
                &Option::<crate::FirstPrompt>::None,
            )?;
        }
        Ok(())
    }

    pub fn first_prompt(&self) -> Result<Option<crate::FirstPrompt>, String> {
        let path = self.root.join("client/first-prompt.json");
        match fs::read(path) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map_err(|e| format!("Cannot restore the first prompt: {e}")),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
            Err(e) => Err(format!("Cannot open the saved first prompt: {e}")),
        }
    }

    /// Replace the editable draft before dropping its creation and submission
    /// identities. A crash between the writes leaves those IDs retryable.
    pub fn finish_first_prompt(
        &self,
        id: &agent_chat_protocol::CommandId,
        draft: &crate::FirstDraft,
    ) -> Result<(), String> {
        let (directory, _lock) = self.lock_window()?;
        if self
            .first_prompt()?
            .is_some_and(|prompt| &prompt.submission_id == id)
        {
            Self::write_client_json(&directory, "new-chat-draft.json", draft)?;
            Self::write_client_json(
                &directory,
                "first-prompt.json",
                &Option::<crate::FirstPrompt>::None,
            )?;
        }
        Ok(())
    }
    /// Keep an edited composer separately from any in-flight first send.
    pub fn save_new_chat_draft(&self, draft: &crate::FirstDraft) -> Result<(), String> {
        self.save_client_json("new-chat-draft.json", draft)
    }

    pub fn new_chat_draft(&self) -> Result<Option<crate::FirstDraft>, String> {
        let path = self.root.join("client/new-chat-draft.json");
        match fs::read(path) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map(Some)
                .map_err(|e| format!("Cannot restore the new-chat draft: {e}")),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
            Err(e) => Err(format!("Cannot open the saved new-chat draft: {e}")),
        }
    }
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
        let lock = Self::open_lock(&directory.join("window.lock"))?;
        lock.lock().map_err(|e| e.to_string())?;
        Ok((directory, lock))
    }

    fn open_lock(path: &Path) -> Result<fs::File, String> {
        let mut options = fs::OpenOptions::new();
        options.read(true).write(true).create(true).truncate(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        options.open(path).map_err(|e| e.to_string())
    }
    pub fn save_window(&self, window: &SavedWindow) -> Result<(), String> {
        self.save_client_json("window.json", window)
    }

    fn save_client_json(&self, name: &str, value: &impl Serialize) -> Result<(), String> {
        let (directory, _lock) = self.lock_window()?;
        Self::write_client_json(&directory, name, value)
    }

    fn write_client_json(
        directory: &Path,
        name: &str,
        value: &impl Serialize,
    ) -> Result<(), String> {
        let mut file = tempfile::NamedTempFile::new_in(directory).map_err(|e| e.to_string())?;
        serde_json::to_writer(file.as_file_mut(), value).map_err(|e| e.to_string())?;
        file.flush()
            .and_then(|()| file.as_file().sync_all())
            .map_err(|e| e.to_string())?;
        file.persist(directory.join(name))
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
    fn first_send_acknowledgment_keeps_newer_text_and_releases_its_staging_file()
    -> Result<(), String> {
        let directory = tempfile::tempdir().map_err(|e| e.to_string())?;
        let profile = ClientProfile::isolated(directory.path())?;
        let file = profile.stage_first_attachment("test.txt".into(), b"payload")?;
        let prompt = crate::FirstPrompt {
            host: HostIdentity::Local {
                certificate_sha256: "1".repeat(64),
            },
            creation_id: agent_chat_protocol::CommandId::new(),
            submission_id: agent_chat_protocol::CommandId::new(),
            provider_id: "codex".into(),
            project: None,
            title: "First prompt".into(),
            model: None,
            mode: None,
            text: "First prompt".into(),
            files: vec![file.clone()],
        };
        let (previously_sent, attempt) = profile
            .begin_first_prompt(&prompt)?
            .ok_or("new prompt did not get the send lock")?;
        assert!(!previously_sent);
        assert!(profile.begin_first_prompt(&prompt)?.is_none());
        let mut competing = prompt.clone();
        competing.submission_id = agent_chat_protocol::CommandId::new();
        competing.text = "A different first prompt".into();
        assert!(profile.begin_first_prompt(&competing).is_err());
        profile.reject_first_prompt(&competing.submission_id)?;
        drop(attempt);
        assert!(
            profile
                .begin_first_prompt(&prompt)?
                .is_some_and(|(pending, _)| pending)
        );
        let newer = crate::FirstDraft {
            text: "Next draft".into(),
            files: vec![],
            agent: Some("codex".into()),
        };
        profile.save_new_chat_draft(&newer)?;
        profile.discard_first_attachment(&file)?;
        assert!(file.path.is_file());
        let reopened = ClientProfile::isolated(directory.path())?;
        assert_eq!(reopened.first_prompt()?, Some(prompt.clone()));
        assert_eq!(reopened.new_chat_draft()?, Some(newer.clone()));
        reopened.finish_first_prompt(&agent_chat_protocol::CommandId::new(), &newer)?;
        assert_eq!(reopened.first_prompt()?, Some(prompt.clone()));
        reopened.finish_first_prompt(&prompt.submission_id, &newer)?;
        assert_eq!(reopened.first_prompt()?, None);
        assert_eq!(reopened.new_chat_draft()?, Some(newer));
        reopened.discard_first_attachment(&file)?;
        assert!(!file.path.exists());
        Ok(())
    }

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
