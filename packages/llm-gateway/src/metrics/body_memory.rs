//! The memory for the bodies of turns that wait for the archive.

use crate::body_scan::json_memory::value_bytes;
use crate::types::CapturedTurn;
use serde_json::json;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

const MAX_KIB: u32 = 64 * 1024;
/// Short, since the turns that follow wait too.
const TIMEOUT: Duration = Duration::from_secs(2);

pub(super) struct BodyMemory(Arc<Semaphore>);

impl Default for BodyMemory {
    fn default() -> Self {
        Self(Arc::new(Semaphore::new(MAX_KIB as usize)))
    }
}

impl BodyMemory {
    /// Wait for room for the turn's bodies. A turn that finds none is recorded without them, and
    /// one that needs more than all of it waits for all.
    pub(super) async fn hold(&self, turn: &mut CapturedTurn) -> Option<OwnedSemaphorePermit> {
        let bytes = value_bytes(&turn.request_body) + value_bytes(&turn.response_body);
        let kib = u32::try_from(bytes.div_ceil(1024)).unwrap_or(u32::MAX);
        let room = Arc::clone(&self.0).acquire_many_owned(kib.min(MAX_KIB));
        if let Ok(Ok(held)) = tokio::time::timeout(TIMEOUT, room).await {
            return Some(held);
        }
        tracing::warn!(trace_id = %turn.trace_id, bytes, "archive is behind; leaving bodies out");
        turn.request_body = json!({ "omitted": "the archive was behind" });
        turn.response_body = turn.request_body.clone();
        None
    }
}
