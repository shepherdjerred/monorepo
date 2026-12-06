//! The collector tick loop: commands, pairing, observation, and upload cadence.

use scout_client_core::backend::{BackendError, ScoutBackendClient};
use scout_client_core::credentials::DeviceCredential;
use scout_client_core::diagnostics::DiagnosticCategory;
use scout_client_core::diagnostics::DiagnosticEvent;
use scout_client_core::diagnostics::DiagnosticLevel;
use scout_client_core::diagnostics::DiagnosticOutcome;
use scout_client_core::diagnostics::Diagnostics;
use scout_client_core::lcu::LiveClient;
use scout_client_core::outbox::ObservationOutbox;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::mpsc;
use tokio::sync::watch;
use uuid::Uuid;

use super::RuntimeCommand;
use super::collection;
use super::gameflow::collect_once;
use super::live_game::LiveGame;
use super::pairing::{CommandContext, PendingPairing, handle_command, poll_pairing};
use super::paths::outbox_path;
use super::replay::{
    ReplayUploadTask, cancel_replay_upload, finish_replay_upload, record_backend_outcome,
    start_replay_upload,
};
use super::state::{StateHub, observe_upgrade_requirement, set_error, update_state};
use super::upload::{UploadContext, upload_pending};
use super::usage::{UsageChannel, UsageQueue};
use crate::startup;

/// First wait after a transient check-in or observation-upload failure.
pub(super) const INITIAL_UPLOAD_BACKOFF: Duration = Duration::from_secs(5);

/// Cap on the exponential upload backoff.
pub(super) const MAX_UPLOAD_BACKOFF: Duration = Duration::from_secs(60);

/// Continuous server-side outage duration before escalating once to `Error`.
pub(super) const OUTAGE_ESCALATION_AFTER: Duration = Duration::from_secs(300);

/// Exponential backoff and sustained-outage tracking for backend check-ins and
/// observation uploads.
///
/// Transient failures pace retries (`5s -> 10s -> 20s -> 40s -> 60s`) without
/// slowing local LCU polling, which continues spooling into SQLite on every
/// two-second tick. A transient server-side error (`502`/`503`/`504`/`52x`)
/// that persists continuously for at least [`OUTAGE_ESCALATION_AFTER`]
/// escalates to `Error` at most once per outage episode, resetting on success.
#[derive(Debug, Default)]
pub(super) struct UploadBackoff {
    consecutive_failures: u32,
    not_before: Option<tokio::time::Instant>,
    outage_started_at: Option<tokio::time::Instant>,
    episode_escalated: bool,
}

impl UploadBackoff {
    /// Whether the backend may be contacted at `now`.
    #[must_use]
    pub(super) fn is_ready(&self, now: tokio::time::Instant) -> bool {
        self.not_before.is_none_or(|at| now >= at)
    }

    /// Clear all backoff and outage state after a successful backend call or disconnect.
    pub(super) fn reset(&mut self) {
        self.consecutive_failures = 0;
        self.not_before = None;
        self.outage_started_at = None;
        self.episode_escalated = false;
    }

    /// Update backoff state from one backend attempt and return whether this
    /// failure should escalate from `Warn` to `Error`.
    pub(super) fn observe<T>(
        &mut self,
        outcome: &Result<T, BackendError>,
        now: tokio::time::Instant,
    ) -> bool {
        let Err(error) = outcome else {
            self.reset();
            return false;
        };
        if !error.is_transient() {
            self.outage_started_at = None;
            return false;
        }
        self.consecutive_failures = self.consecutive_failures.saturating_add(1);
        self.not_before = Some(now + Self::delay_for_failures(self.consecutive_failures));
        if error.is_transient_server_error() && !error.is_designed_retry() {
            let started = *self.outage_started_at.get_or_insert(now);
            if !self.episode_escalated
                && now.saturating_duration_since(started) >= OUTAGE_ESCALATION_AFTER
            {
                self.episode_escalated = true;
                return true;
            }
        } else {
            self.outage_started_at = None;
        }
        false
    }

    fn delay_for_failures(consecutive_failures: u32) -> Duration {
        let shift = consecutive_failures.saturating_sub(1).min(4);
        let multiplier = 1_u32 << shift;
        INITIAL_UPLOAD_BACKOFF
            .saturating_mul(multiplier)
            .min(MAX_UPLOAD_BACKOFF)
    }
}

pub(super) async fn run_collector(
    state: Arc<StateHub>,
    diagnostics: Arc<Diagnostics>,
    mut shutdown: watch::Receiver<bool>,
    mut commands: mpsc::UnboundedReceiver<RuntimeCommand>,
    backend_origin: String,
    usage: UsageChannel,
) {
    record_collector_started(&diagnostics);
    let Some((backend, mut credential, mut outbox)) = collector_resources(&state, &backend_origin)
    else {
        record_resources_unavailable(&diagnostics);
        return;
    };
    update_state(&state, |snapshot| snapshot.paired = credential.is_some());
    load_startup_state(&state, &backend_origin);
    let mut pending_pairing: Option<PendingPairing> = None;
    let mut payloads = HashMap::new();
    let (live_client, mut live_game) = create_live_game(&state, &diagnostics);
    let mut tick_number = 0_u64;
    let mut checked_in_device: Option<Uuid> = None;
    let mut upload_backoff = UploadBackoff::default();
    let mut replay_upload_task: Option<ReplayUploadTask> = None;
    let mut collection_workers = collection::CollectionWorkers::default();
    let mut ticker = collection_interval();

    loop {
        tokio::select! {
            changed = shutdown.changed() => {
                if changed.is_err() || *shutdown.borrow() {
                    cancel_replay_upload(&mut replay_upload_task);
                    collection_workers.stop();
                    return;
                }
            }
            command = commands.recv() => {
                if let Some(command) = command {
                    if matches!(&command, RuntimeCommand::Disconnect) {
                        cancel_replay_upload(&mut replay_upload_task);
                        collection_workers.stop();
                        upload_backoff.reset();
                    }
                    handle_command(
                        command,
                        CommandContext {
                            state: &state,
                            backend: &backend,
                            backend_origin: &backend_origin,
                            outbox: &outbox,
                            diagnostics: &diagnostics,
                        },
                        &mut credential,
                        &mut pending_pairing,
                    ).await;
                }
            }
            _ = ticker.tick() => {
                tick_number = tick_number.saturating_add(1);
                finish_replay_upload(&state, &mut replay_upload_task).await;
                if let Err(error) = poll_pairing(
                    &state,
                    &backend,
                    &mut outbox,
                    &mut payloads,
                    &mut credential,
                    &mut pending_pairing,
                    &usage.queue,
                ).await {
                    set_error(&state, error);
                }
                if let Some(active_credential) = &credential
                    && let Err(error) = collect_and_upload_observations(ObservationTickContext {
                        state: &state,
                        backend: &backend,
                        outbox: &outbox,
                        credential: active_credential,
                        checked_in_device: &mut checked_in_device,
                        upload_backoff: &mut upload_backoff,
                        payloads: &mut payloads,
                        live_client: live_client.as_ref(),
                        tick_number,
                        diagnostics: &diagnostics,
                        usage: &usage.queue,
                    }).await
                {
                    set_error(&state, error);
                }
                live_game.tick(&state, &diagnostics, credential.as_ref().map(|_| &outbox), &payloads).await;
                collection_workers.tick(&state, &outbox, &diagnostics, tick_number, credential.as_ref().is_some_and(|credential| checked_in_device == Some(credential.device_id))).await;
                usage.flush_after_check_in(&backend, credential.as_ref(), checked_in_device, &diagnostics);
                if tick_number % 15 == 1 {
                    maybe_start_replay_upload(
                        &backend,
                        &outbox,
                        credential.as_ref(),
                        checked_in_device,
                        &diagnostics,
                        &mut replay_upload_task,
                    );
                }
            }
        }
    }
}

fn maybe_start_replay_upload(
    backend: &ScoutBackendClient,
    outbox: &ObservationOutbox,
    credential: Option<&DeviceCredential>,
    checked_in_device: Option<Uuid>,
    diagnostics: &Arc<Diagnostics>,
    replay_upload_task: &mut Option<ReplayUploadTask>,
) {
    if replay_upload_task.is_none()
        && let Some(active_credential) = credential
        && checked_in_device == Some(active_credential.device_id)
    {
        *replay_upload_task = Some(start_replay_upload(
            backend,
            outbox,
            active_credential,
            diagnostics,
        ));
    }
}

fn record_collector_started(diagnostics: &Diagnostics) {
    diagnostics.record(DiagnosticEvent::new(
        DiagnosticLevel::Info,
        DiagnosticCategory::Runtime,
        "start_collector",
        DiagnosticOutcome::Succeeded,
    ));
}

fn record_resources_unavailable(diagnostics: &Diagnostics) {
    diagnostics.record(
        DiagnosticEvent::new(
            DiagnosticLevel::Critical,
            DiagnosticCategory::Runtime,
            "open_resources",
            DiagnosticOutcome::Failed,
        )
        .with_detail("backend client, credential store, or outbox unavailable"),
    );
}

/// The collection tick. `Delay` keeps ticks evenly spaced after a sleep/resume
/// or a slow pass; the default `Burst` would fire every missed tick back to
/// back, hammering League's client and the backend.
pub(super) fn collection_interval() -> tokio::time::Interval {
    let mut ticker = tokio::time::interval(Duration::from_secs(2));
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    ticker
}

pub(super) struct ObservationTickContext<'a> {
    state: &'a StateHub,
    backend: &'a ScoutBackendClient,
    outbox: &'a ObservationOutbox,
    credential: &'a DeviceCredential,
    checked_in_device: &'a mut Option<Uuid>,
    upload_backoff: &'a mut UploadBackoff,
    payloads: &'a mut HashMap<String, Vec<u8>>,
    live_client: Option<&'a LiveClient>,
    tick_number: u64,
    diagnostics: &'a Diagnostics,
    usage: &'a UsageQueue,
}

trait LocalCollector {
    fn collect(
        &mut self,
        context: &mut ObservationTickContext<'_>,
    ) -> impl std::future::Future<Output = Result<(), String>>;
}

struct LcuCollector;

impl LocalCollector for LcuCollector {
    fn collect(
        &mut self,
        context: &mut ObservationTickContext<'_>,
    ) -> impl std::future::Future<Output = Result<(), String>> {
        collect_once(
            context.state,
            context.outbox,
            context.payloads,
            context.live_client,
            context.tick_number,
            context.diagnostics,
        )
    }
}

pub(super) async fn collect_and_upload_observations(
    context: ObservationTickContext<'_>,
) -> Result<(), String> {
    collect_and_upload_with(context, &mut LcuCollector, None).await
}

async fn collect_and_upload_with(
    mut context: ObservationTickContext<'_>,
    collector: &mut impl LocalCollector,
    override_now: Option<tokio::time::Instant>,
) -> Result<(), String> {
    let mut tick_error = None;
    let already_checked_in = *context.checked_in_device == Some(context.credential.device_id);
    let checked_in = if already_checked_in {
        true
    } else if context
        .upload_backoff
        .is_ready(override_now.unwrap_or_else(tokio::time::Instant::now))
    {
        if let Err(error) = ensure_checked_in(&mut context, override_now).await {
            tick_error.get_or_insert(error);
            false
        } else {
            true
        }
    } else {
        false
    };
    let collection_ready = if checked_in {
        true
    } else {
        match context.outbox.sequence_is_synchronized() {
            Ok(synchronized) => synchronized,
            Err(error) => {
                tick_error.get_or_insert(error.to_string());
                false
            }
        }
    };
    // Collection is local and durable once this database has learned the
    // paired device's backend sequence floor. A recreated outbox must wait for
    // its first check-in; an initialized one keeps preserving ephemeral LCU
    // evidence throughout a later backend outage.
    if collection_ready && let Err(error) = collector.collect(&mut context).await {
        // A collection failure drops an observation before it is ever durable,
        // so it leaves no trace anywhere else. An envelope the contract
        // refuses — an empty platformId, say — looks from the outside exactly
        // like a quiet client.
        context.diagnostics.counters().observation_rejected();
        context.diagnostics.record(
            DiagnosticEvent::new(
                DiagnosticLevel::Warn,
                DiagnosticCategory::Protocol,
                "collect_observations",
                DiagnosticOutcome::Failed,
            )
            .with_detail(&error),
        );
        tick_error.get_or_insert(error);
    }
    if checked_in
        && context
            .upload_backoff
            .is_ready(override_now.unwrap_or_else(tokio::time::Instant::now))
        && let Err(error) = upload_pending(
            UploadContext {
                state: context.state,
                backend: context.backend,
                outbox: context.outbox,
                credential: context.credential,
                upload_backoff: context.upload_backoff,
                diagnostics: context.diagnostics,
                usage: context.usage,
            },
            override_now,
        )
        .await
    {
        tick_error.get_or_insert(error);
    }
    tick_error.map_or(Ok(()), Err)
}

pub(super) fn collector_resources(
    state: &StateHub,
    backend_origin: &str,
) -> Option<(
    ScoutBackendClient,
    Option<DeviceCredential>,
    ObservationOutbox,
)> {
    let backend = ScoutBackendClient::new(backend_origin)
        .map_err(|error| set_error(state, error.to_string()))
        .ok()?;
    let credential = match DeviceCredential::load(backend.credential_scope()) {
        Ok(value) => value,
        Err(error) => {
            set_error(state, error.to_string());
            None
        }
    };
    let outbox = ObservationOutbox::open(outbox_path(
        backend.credential_scope(),
        credential.as_ref().map(|value| value.device_id),
    ))
    .map_err(|error| set_error(state, format!("Could not open durable outbox: {error}")))
    .ok()?;
    Some((backend, credential, outbox))
}

pub(super) fn load_startup_state(state: &StateHub, backend_origin: &str) {
    match startup::is_enabled(backend_origin) {
        Ok(enabled) => update_state(state, |snapshot| snapshot.start_at_login = enabled),
        Err(error) => set_error(
            state,
            format!("Could not read start-at-login setting: {error}"),
        ),
    }
}

async fn ensure_checked_in(
    context: &mut ObservationTickContext<'_>,
    override_now: Option<tokio::time::Instant>,
) -> Result<(), String> {
    if *context.checked_in_device == Some(context.credential.device_id) {
        return Ok(());
    }
    let started = std::time::Instant::now();
    let outcome = context
        .backend
        .check_in(context.credential, env!("CARGO_PKG_VERSION"))
        .await;
    observe_upgrade_requirement(context.state, &outcome);
    let escalate_transient = context.upload_backoff.observe(
        &outcome,
        override_now.unwrap_or_else(tokio::time::Instant::now),
    );
    let next_sequence = record_backend_outcome(
        context.diagnostics,
        "check_in",
        started,
        outcome,
        None,
        escalate_transient,
    )?;
    context
        .outbox
        .ensure_next_sequence_at_least(next_sequence)
        .map_err(|error| error.to_string())?;
    *context.checked_in_device = Some(context.credential.device_id);
    Ok(())
}

/// The loopback Live Client adapter, and the live game state that polls it.
fn create_live_game(
    state: &StateHub,
    diagnostics: &Arc<Diagnostics>,
) -> (Option<LiveClient>, LiveGame) {
    let client = match LiveClient::new() {
        Ok(client) => Some(client),
        Err(error) => {
            set_error(state, error.to_string());
            None
        }
    };
    let live_game = LiveGame::new(client.clone(), diagnostics);
    (client, live_game)
}

#[cfg(test)]
mod tests {
    use super::*;
    use scout_client_core::protocol::{ObservationEnvelope, ObservationKind};
    use serde_json::json;

    use super::super::mock_lcu::MockLcu;

    #[tokio::test(start_paused = true)]
    async fn a_long_stall_yields_one_tick_not_a_burst() {
        let mut ticker = collection_interval();
        ticker.tick().await;
        // Simulate sleep/resume: the clock jumps far past many ticks.
        tokio::time::advance(Duration::from_secs(600)).await;
        ticker.tick().await;
        let started = tokio::time::Instant::now();
        // With Burst the next tick would be immediate; with Delay it waits a full period.
        ticker.tick().await;
        assert_eq!(started.elapsed(), Duration::from_secs(2));
    }

    #[test]
    fn upload_backoff_progresses_exponentially_to_60s_and_resets_on_success() {
        let mut backoff = UploadBackoff::default();
        let mut now = tokio::time::Instant::now();
        assert!(backoff.is_ready(now));

        let expected_waits = [5_u64, 10, 20, 40, 60, 60];
        for wait in expected_waits {
            let err: Result<(), BackendError> = Err(BackendError::Rejected {
                status: 502,
                message: "error code: 502".to_owned(),
            });
            assert!(!backoff.observe(&err, now));
            assert!(!backoff.is_ready(now));
            assert!(!backoff.is_ready(now + Duration::from_secs(wait - 1)));
            assert!(backoff.is_ready(now + Duration::from_secs(wait)));
            now += Duration::from_secs(wait);
        }

        // Reset on success returns to immediate readiness and a fresh 5s start.
        assert!(!backoff.observe(&Ok(()), now));
        assert!(backoff.is_ready(now));

        let err: Result<(), BackendError> = Err(BackendError::Rejected {
            status: 502,
            message: "error code: 502".to_owned(),
        });
        assert!(!backoff.observe(&err, now));
        assert!(!backoff.is_ready(now + Duration::from_secs(4)));
        assert!(backoff.is_ready(now + Duration::from_secs(5)));
    }

    #[test]
    fn sustained_502_outage_escalates_once_per_episode_after_five_minutes() {
        let mut backoff = UploadBackoff::default();
        let base = tokio::time::Instant::now();
        let gateway_502 = || -> Result<(), BackendError> {
            Err(BackendError::Rejected {
                status: 502,
                message: "error code: 502".to_owned(),
            })
        };

        // Under 5 minutes: never escalates.
        for offset in [0_u64, 5, 15, 35, 75, 135, 195, 255, 299] {
            assert!(
                !backoff.observe(&gateway_502(), base + Duration::from_secs(offset)),
                "should not escalate at t=+{offset}s"
            );
        }

        // At >= 5 minutes (300s): escalates once.
        assert!(backoff.observe(&gateway_502(), base + Duration::from_secs(300)));
        // Subsequent failures in the same outage episode stay Warn.
        assert!(!backoff.observe(&gateway_502(), base + Duration::from_secs(360)));
        assert!(!backoff.observe(&gateway_502(), base + Duration::from_secs(420)));

        // Recovery resets the episode; a later 5-minute outage escalates once again.
        assert!(!backoff.observe(&Ok(()), base + Duration::from_secs(480)));
        let second_episode = base + Duration::from_secs(500);
        assert!(!backoff.observe(&gateway_502(), second_episode));
        assert!(!backoff.observe(&gateway_502(), second_episode + Duration::from_secs(299)));
        assert!(backoff.observe(&gateway_502(), second_episode + Duration::from_secs(300)));
        assert!(!backoff.observe(&gateway_502(), second_episode + Duration::from_secs(360)));
    }

    #[tokio::test]
    async fn transport_errors_back_off_without_ever_escalating_to_error()
    -> Result<(), Box<dyn std::error::Error>> {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let closed_origin = format!("http://{}", listener.local_addr()?);
        drop(listener);
        let backend = ScoutBackendClient::new(&closed_origin)?;
        let credential = DeviceCredential {
            device_id: Uuid::new_v4(),
            token: "token".to_owned(),
        };

        let mut backoff = UploadBackoff::default();
        let base = tokio::time::Instant::now();
        for offset in [0_u64, 5, 15, 35, 75, 135, 195, 255, 315, 600] {
            let outcome = backend.check_in(&credential, "0.1.0").await;
            assert!(matches!(outcome, Err(BackendError::Request(_))));
            assert!(
                !backoff.observe(&outcome, base + Duration::from_secs(offset)),
                "transport errors must remain Warn even at t=+{offset}s"
            );
        }
        assert!(!backoff.is_ready(base + Duration::from_secs(659)));
        assert!(backoff.is_ready(base + Duration::from_mins(11)));
        Ok(())
    }

    struct EnqueueingCollector {
        calls: usize,
    }

    impl LocalCollector for EnqueueingCollector {
        fn collect(
            &mut self,
            context: &mut ObservationTickContext<'_>,
        ) -> impl std::future::Future<Output = Result<(), String>> {
            self.calls += 1;
            let result = (|| {
                let observation = ObservationEnvelope::new(
                    context
                        .outbox
                        .next_sequence()
                        .map_err(|error| error.to_string())?,
                    ObservationKind::Gameflow,
                    "test",
                    json!({ "resource": "gameflow_phase", "data": { "tick": context.tick_number } }),
                )
                .map_err(|error| error.to_string())?;
                context
                    .outbox
                    .enqueue(&observation)
                    .map_err(|error| error.to_string())
            })();
            std::future::ready(result)
        }
    }

    #[tokio::test]
    async fn local_collection_continues_spooling_durably_during_upload_backoff()
    -> Result<(), Box<dyn std::error::Error>> {
        let directory = std::env::temp_dir().join(format!("scout-collect-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&directory)?;
        let outbox = ObservationOutbox::open(directory.join("outbox.db"))?;
        outbox.ensure_next_sequence_at_least(1)?;

        let server = MockLcu::start().await?;
        let upload_path = "/api/scout-client/v1/observations/batch";
        server.answer(upload_path, 502, &json!("error code: 502"));

        let backend = ScoutBackendClient::new(&server.origin())?;
        let credential = DeviceCredential {
            device_id: Uuid::new_v4(),
            token: "token".to_owned(),
        };
        let state = StateHub::default();
        let diagnostics = Diagnostics::in_memory();
        let usage = UsageQueue::default();
        let mut checked_in_device = Some(credential.device_id);
        let mut upload_backoff = UploadBackoff::default();
        let mut payloads = HashMap::new();
        let mut collector = EnqueueingCollector { calls: 0 };
        let base = tokio::time::Instant::now();

        // Tick 1 at t=0s: collects 1 observation, attempts upload -> 502 -> backs off 5s.
        let tick1 = collect_and_upload_with(
            ObservationTickContext {
                state: &state,
                backend: &backend,
                outbox: &outbox,
                credential: &credential,
                checked_in_device: &mut checked_in_device,
                upload_backoff: &mut upload_backoff,
                payloads: &mut payloads,
                live_client: None,
                tick_number: 1,
                diagnostics: &diagnostics,
                usage: &usage,
            },
            &mut collector,
            Some(base),
        )
        .await;
        assert!(tick1.is_err());
        assert_eq!(collector.calls, 1);
        assert_eq!(server.requests(upload_path), 1);
        assert_eq!(outbox.pending(100)?.len(), 1);

        // Ticks 2 & 3 at t=2s and t=4s (inside the 5s backoff window):
        // local collection keeps running and spooling into SQLite, while zero
        // additional upload requests hit the backend.
        for (tick_number, offset_secs) in [(2_u64, 2_u64), (3, 4)] {
            collect_and_upload_with(
                ObservationTickContext {
                    state: &state,
                    backend: &backend,
                    outbox: &outbox,
                    credential: &credential,
                    checked_in_device: &mut checked_in_device,
                    upload_backoff: &mut upload_backoff,
                    payloads: &mut payloads,
                    live_client: None,
                    tick_number,
                    diagnostics: &diagnostics,
                    usage: &usage,
                },
                &mut collector,
                Some(base + Duration::from_secs(offset_secs)),
            )
            .await?;
        }
        assert_eq!(collector.calls, 3);
        assert_eq!(server.requests(upload_path), 1);
        assert_eq!(outbox.pending(100)?.len(), 3);

        // Tick 4 at t=6s (past the 5s backoff): upload retries (now 2nd attempt -> 10s backoff)
        // while collection continues.
        let tick4 = collect_and_upload_with(
            ObservationTickContext {
                state: &state,
                backend: &backend,
                outbox: &outbox,
                credential: &credential,
                checked_in_device: &mut checked_in_device,
                upload_backoff: &mut upload_backoff,
                payloads: &mut payloads,
                live_client: None,
                tick_number: 4,
                diagnostics: &diagnostics,
                usage: &usage,
            },
            &mut collector,
            Some(base + Duration::from_secs(6)),
        )
        .await;
        assert!(tick4.is_err());
        assert_eq!(collector.calls, 4);
        assert_eq!(server.requests(upload_path), 2);
        assert_eq!(outbox.pending(100)?.len(), 4);

        drop(outbox);
        std::fs::remove_dir_all(&directory)?;
        Ok(())
    }
}
