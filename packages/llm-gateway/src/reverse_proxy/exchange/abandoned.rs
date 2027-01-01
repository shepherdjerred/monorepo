//! Requests that go on after their caller has left, so that what they cost is known.

use crate::reverse_proxy::inbound::{
    REQUEST_MEMORY_KIB, SMALL_REQUEST_MEMORY_KIB, SMALL_STRUCTURE_BYTES,
};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{Semaphore, watch};

/// How long a request may go on without its caller before it is given up as unpriced.
const ABANDONED_LIFETIME: Duration = Duration::from_secs(5 * 60);
/// Memory for all abandoned requests of this process. They keep their part of the memory for
/// parsed requests, so this leaves half of it to requests whose caller waits.
const ABANDONED_KIB: usize = REQUEST_MEMORY_KIB / 2;
/// Room for the task, the headers and the part of the answer that is archived.
const OVERHEAD_KIB: usize = 128;
/// The most that abandoned requests hold of the memory for small ones, which is less than half.
const ABANDONED_SMALL_KIB: usize = ABANDONED_KIB / (SMALL_KIB + OVERHEAD_KIB) * SMALL_KIB;
const SMALL_KIB: usize = SMALL_STRUCTURE_BYTES / 1024;
const _: () = assert!(ABANDONED_SMALL_KIB <= SMALL_REQUEST_MEMORY_KIB / 2);
/// Largest part of an abandoned request's answer that is archived.
pub(in crate::reverse_proxy) const ABANDONED_TEE_BYTES: usize = 64 * 1024;

/// Held for as long as the caller waits for the response.
pub(in crate::reverse_proxy) struct Present {
    _dropped_when_left: watch::Sender<()>,
}

/// Tells whether the caller still waits for the response.
#[derive(Clone)]
pub(in crate::reverse_proxy) struct Caller(watch::Receiver<()>);

impl Caller {
    pub(in crate::reverse_proxy) fn arrive() -> (Present, Self) {
        let (present, caller) = watch::channel(());
        (
            Present {
                _dropped_when_left: present,
            },
            Self(caller),
        )
    }

    pub(in crate::reverse_proxy) fn has_left(&self) -> bool {
        self.0.has_changed().is_err()
    }

    /// Wait until the caller has left.
    pub(in crate::reverse_proxy) async fn left(&self) {
        let mut caller = self.0.clone();
        while caller.changed().await.is_ok() {}
    }
}

/// Bounds what abandoned requests take together, so that they cannot hold up new ones.
#[derive(Clone, Debug)]
pub(in crate::reverse_proxy) struct AbandonedRequests(Arc<Semaphore>);

impl Default for AbandonedRequests {
    fn default() -> Self {
        Self(Arc::new(Semaphore::new(ABANDONED_KIB)))
    }
}

impl AbandonedRequests {
    /// Wait until a request of `bytes` has to end: once its caller has left, that is after
    /// [`ABANDONED_LIFETIME`], or at once if there is no room for it. Until then this holds its room.
    pub(in crate::reverse_proxy) async fn out_of_time(self, caller: Caller, bytes: usize) {
        caller.left().await;
        let kib = u32::try_from(bytes.div_ceil(1024) + OVERHEAD_KIB).unwrap_or(u32::MAX);
        let Ok(_room) = self.0.try_acquire_many_owned(kib) else {
            tracing::warn!(
                bytes,
                "no room to go on without the caller; ending the request"
            );
            return;
        };
        tokio::time::sleep(ABANDONED_LIFETIME).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::FutureExt;

    const MIB: usize = 1024 * 1024;

    #[tokio::test(start_paused = true)]
    async fn an_abandoned_request_ends_after_its_lifetime() {
        let (present, caller) = Caller::arrive();
        let mut end = Box::pin(AbandonedRequests::default().out_of_time(caller.clone(), MIB));
        assert!((&mut end).now_or_never().is_none());
        tokio::time::advance(ABANDONED_LIFETIME * 2).await;
        assert!(
            (&mut end).now_or_never().is_none(),
            "the caller still waits"
        );

        drop(present);
        assert!(caller.has_left());
        assert!((&mut end).now_or_never().is_none());
        tokio::time::advance(ABANDONED_LIFETIME.saturating_sub(Duration::from_secs(1))).await;
        assert!((&mut end).now_or_never().is_none());
        tokio::time::advance(Duration::from_secs(1)).await;
        assert!((&mut end).now_or_never().is_some());
    }

    #[tokio::test(start_paused = true)]
    async fn a_request_without_room_ends_at_once() {
        let requests = AbandonedRequests::default();
        let abandon = |bytes| {
            let (_, caller) = Caller::arrive();
            Box::pin(requests.clone().out_of_time(caller, bytes))
        };
        let mut first = abandon(20 * MIB);
        assert!((&mut first).now_or_never().is_none());
        assert!(abandon(20 * MIB).now_or_never().is_some());
        assert!(abandon(usize::MAX - 1024).now_or_never().is_some());
        assert!(
            abandon(MIB).now_or_never().is_none(),
            "a small one still fits"
        );
        drop(first);
        assert!(abandon(20 * MIB).now_or_never().is_none());
    }
}
