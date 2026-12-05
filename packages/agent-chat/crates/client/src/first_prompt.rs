//! A first prompt is kept independently of existing chat drafts until the host
//! acknowledges its command. It can be retried after reconnect or app restart.
use std::path::PathBuf;

use agent_chat_protocol::{CommandId, WorkspaceMode};
use serde::{Deserialize, Serialize};

use crate::HostIdentity;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct FirstProject {
    pub id: String,
    pub mode: WorkspaceMode,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct StagedAttachment {
    pub name: String,
    pub path: PathBuf,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct FirstDraft {
    pub text: String,
    pub files: Vec<StagedAttachment>,
    pub agent: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct FirstPrompt {
    pub host: HostIdentity,
    pub creation_id: CommandId,
    pub submission_id: CommandId,
    pub provider_id: String,
    pub project: Option<FirstProject>,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    pub text: String,
    pub files: Vec<StagedAttachment>,
}
