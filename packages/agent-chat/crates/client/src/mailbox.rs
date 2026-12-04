//! Messaging access for a provider running inside a managed chat.
use crate::transport::{Address, Api};
use agent_chat_protocol::{AgentChatInfo, AgentMessage, AgentSend};
use serde::Deserialize;
use std::{
    fs::File,
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
struct Credential {
    token: String,
    endpoint_file: PathBuf,
}

/// A chat-scoped connection to the local coordinator over pinned TLS.
pub struct Mailbox(Api);

impl Mailbox {
    /// Read the endpoint separately so a coordinator restart can change its port.
    pub fn open(path: &Path) -> Result<Self, String> {
        let file = File::open(path).map_err(|e| format!("Cannot open the chat credential: {e}"))?;
        let credential: Credential =
            serde_json::from_reader(file).map_err(|e| format!("Invalid chat credential: {e}"))?;
        let endpoint = File::open(credential.endpoint_file)
            .map_err(|e| format!("Cannot discover the coordinator: {e}"))?;
        let address = serde_json::from_reader::<_, Address>(endpoint)
            .map_err(|e| format!("Invalid coordinator endpoint: {e}"))?;
        Api::new(&address, credential.token).map(Self)
    }

    pub fn chats(&self) -> Result<Vec<AgentChatInfo>, String> {
        self.0.get(&["agent", "chats"])
    }

    pub fn send(&self, message: &AgentSend) -> Result<AgentMessage, String> {
        self.0.post(&["agent", "send"], message)
    }

    pub fn receipt(&self, id: &str) -> Result<AgentMessage, String> {
        self.0.get(&["agent", "messages", id])
    }
}
