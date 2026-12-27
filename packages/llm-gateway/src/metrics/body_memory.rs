//! The memory for the bodies of turns that wait for the archive.

use crate::body_scan::json_memory::is_unparsed;
use crate::body_scan::value_memory::value_bytes;
use crate::types::CapturedTurn;
use crate::types::body_cut::BodyCut;
use prometheus_client::encoding::EncodeLabelSet;
use prometheus_client::metrics::counter::Counter;
use prometheus_client::metrics::family::Family;
use prometheus_client::registry::Registry;
use serde_json::json;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

const MAX_KIB: u32 = 64 * 1024;
/// Short, since the turns that follow wait too.
pub(super) const TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Clone, Debug, Hash, PartialEq, Eq, EncodeLabelSet)]
struct BodyCutLabels {
    reason: &'static str,
}

/// Counts bodies that the archive has less than the whole of.
#[derive(Debug)]
pub(super) struct BodyCuts(Family<BodyCutLabels, Counter>);

impl BodyCuts {
    pub(super) fn register(registry: &mut Registry) -> Self {
        let cuts = Self(Family::default());
        // An alert on the increase would miss the first one if its series began at one.
        for reason in BodyCut::ALL {
            drop(cuts.counter(reason));
        }
        registry.register(
            "gateway_archive_body_cuts",
            "Total bodies archived shortened, as unparsed text or not at all",
            cuts.0.clone(),
        );
        cuts
    }

    fn counter(&self, reason: BodyCut) -> Counter {
        let reason = reason.as_str();
        self.0.get_or_create(&BodyCutLabels { reason }).clone()
    }

    pub(super) fn count(&self, reason: BodyCut) {
        self.counter(reason).inc();
    }
}

pub(super) struct BodyMemory(Arc<Semaphore>);

impl Default for BodyMemory {
    fn default() -> Self {
        Self(Arc::new(Semaphore::new(MAX_KIB as usize)))
    }
}

impl BodyMemory {
    /// Wait up to `patience` for room for the turn's bodies. A turn that finds none is recorded without them, and
    /// one that needs more than all of it waits for all.
    pub(super) async fn hold(
        &self,
        turn: &mut CapturedTurn,
        cuts: &BodyCuts,
        patience: Duration,
    ) -> Option<OwnedSemaphorePermit> {
        for body in [&turn.request_body, &turn.response_body] {
            if is_unparsed(body) {
                cuts.count(BodyCut::Unparsed);
            }
        }
        let bytes = value_bytes(&turn.request_body) + value_bytes(&turn.response_body);
        let kib = u32::try_from(bytes.div_ceil(1024)).unwrap_or(u32::MAX);
        let room = Arc::clone(&self.0).acquire_many_owned(kib.min(MAX_KIB));
        if let Ok(Ok(held)) = tokio::time::timeout(patience, room).await {
            return Some(held);
        }
        for body in [&turn.request_body, &turn.response_body] {
            if !body.is_null() {
                cuts.count(BodyCut::ArchiveFull);
            }
        }
        tracing::warn!(trace_id = %turn.trace_id, bytes, "archive is behind; leaving bodies out");
        turn.request_body = json!({ "omitted": "the archive was behind" });
        turn.response_body = turn.request_body.clone();
        None
    }
}
