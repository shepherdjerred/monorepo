//! Lets the process end without losing the record of what it is doing.

use hyper_util::server::graceful::GracefulConnection;
use std::pin::pin;
use std::time::Duration;
use tokio::sync::watch;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;
use tokio_util::task::task_tracker::TaskTrackerToken;

/// How long new connections are still taken once the process has been told to stop. Kubernetes
/// sends them here until every node has heard that the Pod is ending.
const ACCEPT_LIMIT: Duration = Duration::from_secs(5);
/// How long the process then waits for its work.
pub const DRAIN_LIMIT: Duration = Duration::from_secs(860);
/// How long work that was cut off has to get on record.
const RECORD_LIMIT: Duration = Duration::from_secs(10);
/// How long the telemetry queue has to empty after that.
pub const TELEMETRY_LIMIT: Duration = Duration::from_secs(20);
/// When Kubernetes kills the process: the chart's `terminationGracePeriodSeconds`.
const GRACE_PERIOD: Duration = Duration::from_secs(900);
const _: () = assert!(
    ACCEPT_LIMIT.as_secs()
        + DRAIN_LIMIT.as_secs()
        + RECORD_LIMIT.as_secs()
        + TELEMETRY_LIMIT.as_secs()
        < GRACE_PERIOD.as_secs(),
    "a stop has to fit into the grace period"
);

/// Work that has to be on record before the process exits. Clones share it.
#[derive(Clone, Debug, Default)]
pub struct Lifecycle {
    work: TaskTracker,
    closing: CancellationToken,
    expired: CancellationToken,
}

impl Lifecycle {
    /// Run `task`, and have the process wait for it before it exits.
    pub(crate) fn spawn<T: Send + 'static>(
        &self,
        task: impl Future<Output = T> + Send + 'static,
    ) -> JoinHandle<T> {
        self.work.spawn(task)
    }

    /// Have the process wait until the token is dropped.
    pub(crate) fn hold(&self) -> TaskTrackerToken {
        self.work.token()
    }

    /// Serve `connection`, and have the process wait for it. Once the process has been told to
    /// stop, the connection takes no new requests and closes when those on it have ended.
    pub(crate) async fn serve<C: GracefulConnection>(&self, connection: C) -> Result<(), C::Error> {
        let _held = self.hold();
        let mut connection = pin!(connection);
        tokio::select! {
            served = connection.as_mut() => return served,
            () = self.closing() => connection.as_mut().graceful_shutdown(),
        }
        connection.await
    }

    /// Wait until the process has been told to stop. Connections with nothing to do close then.
    pub(crate) async fn closing(&self) {
        self.closing.cancelled().await;
    }

    /// Whether the process has been told to stop.
    pub(crate) fn is_closing(&self) -> bool {
        self.closing.is_cancelled()
    }

    /// Wait until there is no more time. Work that still goes on has to be recorded as it is.
    pub(crate) async fn expired(self) {
        self.expired.cancelled_owned().await;
    }

    /// Take no new connections after [`ACCEPT_LIMIT`], and wait until `servers` and all work
    /// have ended. Work that is not done [`DRAIN_LIMIT`] later is cut off and recorded.
    pub async fn finish(&self, stop: &watch::Sender<bool>, servers: impl Future<Output = ()>) {
        tokio::time::sleep(ACCEPT_LIMIT).await;
        self.finish_within(DRAIN_LIMIT, stop, servers).await;
    }

    pub(crate) async fn finish_within(
        &self,
        limit: Duration,
        stop: &watch::Sender<bool>,
        servers: impl Future<Output = ()>,
    ) {
        let _ = stop.send(true);
        self.closing.cancel();
        self.work.close();
        let ended = async {
            servers.await;
            self.work.wait().await;
        };
        if tokio::time::timeout(limit, ended).await.is_ok() {
            return;
        }
        tracing::warn!(
            left = self.work.len(),
            "out of time; ending what still runs"
        );
        self.expired.cancel();
        if tokio::time::timeout(RECORD_LIMIT, self.work.wait())
            .await
            .is_err()
        {
            tracing::error!(left = self.work.len(), "exiting with work off record");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::time::Instant;

    async fn finish(lifecycle: &Lifecycle) -> Duration {
        let started = Instant::now();
        let (stop, _servers) = watch::channel(false);
        lifecycle.finish(&stop, std::future::ready(())).await;
        started.elapsed()
    }

    #[tokio::test(start_paused = true)]
    async fn an_idle_process_ends_once_it_takes_no_new_connections() {
        assert_eq!(finish(&Lifecycle::default()).await, ACCEPT_LIMIT);
    }

    #[tokio::test(start_paused = true)]
    async fn new_connections_are_taken_until_kubernetes_sends_no_more() {
        let lifecycle = Lifecycle::default();
        let started = Instant::now();
        let (stop, mut stopped) = watch::channel(false);
        let servers = async {
            assert!(stopped.changed().await.is_ok(), "the servers are told");
            assert_eq!(started.elapsed(), ACCEPT_LIMIT);
        };
        let connections = async {
            lifecycle.closing().await;
            assert_eq!(started.elapsed(), ACCEPT_LIMIT);
        };
        tokio::join!(lifecycle.finish(&stop, servers), connections);
    }

    #[tokio::test(start_paused = true)]
    async fn the_process_ends_with_its_last_work() {
        let lifecycle = Lifecycle::default();
        let work = Duration::from_secs(40);
        lifecycle.spawn(tokio::time::sleep(work));
        let held = lifecycle.hold();
        let late = lifecycle.clone();
        tokio::spawn(async move {
            tokio::time::sleep(work * 2).await;
            // Work may still begin while the process waits.
            late.spawn(tokio::time::sleep(work));
            drop(held);
        });
        assert_eq!(finish(&lifecycle).await, work * 3);
    }

    #[tokio::test(start_paused = true)]
    async fn work_without_end_is_told_that_time_is_up() {
        let lifecycle = Lifecycle::default();
        lifecycle.spawn(lifecycle.clone().expired());
        assert_eq!(finish(&lifecycle).await, ACCEPT_LIMIT + DRAIN_LIMIT);
        let lifecycle = Lifecycle::default();
        lifecycle.spawn(std::future::pending::<()>());
        assert_eq!(
            finish(&lifecycle).await,
            ACCEPT_LIMIT + DRAIN_LIMIT + RECORD_LIMIT
        );
    }
}
