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

#[tokio::test]
async fn check_in_transport_errors_back_off_at_warn_through_collector()
-> Result<(), Box<dyn std::error::Error>> {
    let directory = std::env::temp_dir().join(format!("scout-checkin-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&directory)?;
    let outbox = ObservationOutbox::open(directory.join("outbox.db"))?;

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let closed_origin = format!("http://{}", listener.local_addr()?);
    drop(listener);

    let backend = ScoutBackendClient::new(&closed_origin)?;
    let credential = DeviceCredential {
        device_id: Uuid::new_v4(),
        token: "token".to_owned(),
    };
    let state = StateHub::default();
    let diagnostics = Diagnostics::in_memory();
    let usage = UsageQueue::default();
    let mut checked_in_device = None;
    let mut upload_backoff = UploadBackoff::default();
    let mut payloads = HashMap::new();
    let mut collector = EnqueueingCollector { calls: 0 };
    let base = tokio::time::Instant::now();

    // Attempt 1 at t=0s fails check_in -> Warn/Deferred, enters 5s backoff.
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
    assert_eq!(checked_in_device, None);

    // Inside the 5s backoff window (t=2s, t=4s): no extra check_in attempts fire.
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
    assert_eq!(diagnostics.events().len(), 1);

    // Retries past the 5-minute outage threshold still stay Warn/Deferred,
    // never Error/Failed (so BugsinkSink never forwards offline check-ins).
    for (idx, offset_secs) in [5_u64, 15, 35, 75, 135, 195, 255, 315, 375]
        .into_iter()
        .enumerate()
    {
        let res = collect_and_upload_with(
            ObservationTickContext {
                state: &state,
                backend: &backend,
                outbox: &outbox,
                credential: &credential,
                checked_in_device: &mut checked_in_device,
                upload_backoff: &mut upload_backoff,
                payloads: &mut payloads,
                live_client: None,
                tick_number: 4 + idx as u64,
                diagnostics: &diagnostics,
                usage: &usage,
            },
            &mut collector,
            Some(base + Duration::from_secs(offset_secs)),
        )
        .await;
        assert!(res.is_err());
    }

    let events = diagnostics.events();
    assert_eq!(events.len(), 10);
    for event in &events {
        assert_eq!(event.operation, "check_in");
        assert_eq!(event.level, DiagnosticLevel::Warn);
        assert_eq!(event.outcome, DiagnosticOutcome::Deferred);
        assert_eq!(event.status, None);
    }

    drop(outbox);
    std::fs::remove_dir_all(&directory)?;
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
