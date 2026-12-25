use super::*;
use std::path::Path;

use scout_client_core::diagnostics::DiagnosticLevel;
use scout_client_core::diagnostics::DiagnosticOutcome;
use scout_client_core::diagnostics::Diagnostics;

use super::super::mock_lcu::MockLcu;
use super::offer::{ReplayOfferOutcome, offer_replay};
use uuid::Uuid;

#[test]
fn recovers_the_platform_a_replay_filename_names() {
    // Riot names a match NA1_123456 but the upload route carries only the
    // digits, so the prefix has to travel separately or the server cannot
    // build the canonical match id.
    assert_eq!(
        replay_platform_id(Path::new("NA1-5565990955.rofl")),
        Some("NA1".to_owned())
    );
    assert_eq!(
        replay_platform_id(Path::new("euw1-123456.rofl")),
        Some("EUW1".to_owned())
    );
    assert_eq!(
        replay_platform_id(Path::new("RU_987654.rofl")),
        Some("RU".to_owned())
    );
}

#[test]
fn a_nameless_replay_reports_no_platform_rather_than_a_wrong_one() {
    // Absence is fine: the server falls back to the regions the account
    // has registered. A guess would not be.
    assert_eq!(replay_platform_id(Path::new("5565990955.rofl")), None);
    assert_eq!(replay_platform_id(Path::new("replay.rofl")), None);
    assert_eq!(replay_platform_id(Path::new("TOOLONG1-123.rofl")), None);
}

/// The server's answer to every offer of `game_id` from now on.
fn answer_offer(server: &MockLcu, game_id: &str, decision: &str) {
    server.answer(
        &format!("/api/scout-client/v1/replays/{game_id}/offer"),
        200,
        &serde_json::json!({ "decision": decision }),
    );
}

#[tokio::test]
async fn a_lapsed_rejection_is_offered_again_and_uploaded_only_when_wanted()
-> Result<(), Box<dyn std::error::Error>> {
    use scout_client_core::outbox::REPLAY_REJECTION_RECHECK_MILLIS;

    let directory = std::env::temp_dir().join(format!("scout-recheck-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&directory)?;
    let game_id = "5565990955";
    let replay = directory.join(format!("NA1-{game_id}.rofl"));
    let contents = b"scout replay fixture";
    std::fs::write(&replay, contents)?;
    // Only a file left alone for 30 seconds is a finished replay.
    std::fs::File::options()
        .write(true)
        .open(&replay)?
        .set_modified(std::time::SystemTime::now() - Duration::from_secs(60))?;
    let digest = replay_sha256(replay.clone()).await?;

    let server = MockLcu::start().await?;
    let offer = format!("/api/scout-client/v1/replays/{game_id}/offer");
    let upload = format!("/api/scout-client/v1/replays/{game_id}");
    let backend = ScoutBackendClient::new(&server.origin())?;
    let outbox = ObservationOutbox::open(directory.join("outbox.db"))?;
    let credential = DeviceCredential {
        device_id: Uuid::new_v4(),
        token: "token".to_owned(),
    };
    let diagnostics = Diagnostics::in_memory();
    let scan = |now_millis: i64| {
        let (backend, outbox, credential, diagnostics, directory) =
            (&backend, &outbox, &credential, &diagnostics, &directory);
        async move {
            let mut outcomes = Vec::new();
            for entry in std::fs::read_dir(directory)? {
                let outcome = scan_replay_entry(
                    backend,
                    outbox,
                    credential,
                    diagnostics,
                    &entry?,
                    now_millis,
                )
                .await?;
                outcomes.push(matches!(outcome, ReplayDelivery::Settled));
            }
            Ok::<_, Box<dyn std::error::Error>>(outcomes)
        }
    };
    let interval = REPLAY_REJECTION_RECHECK_MILLIS;

    // The backend has not deployed its reopen yet: the offer is refused.
    answer_offer(&server, game_id, "never");
    let before_refusal = chrono::Utc::now().timestamp_millis();
    scan(before_refusal).await?;
    assert_eq!((server.requests(&offer), server.requests(&upload)), (1, 0));
    // The outbox stamps the refusal from the wall clock, to the second. Read
    // the clock on both sides of the scan: "still stands" counts from before
    // it and "has lapsed" from after it, so a slow machine breaks neither.
    let refused = chrono::Utc::now().timestamp_millis();

    // Within the interval the file is settled without a request.
    scan(refused).await?;
    scan(before_refusal + interval - 2_000).await?;
    assert_eq!((server.requests(&offer), server.requests(&upload)), (1, 0));

    // Once it lapses the scan asks again — the offer only, no bytes — and
    // a repeat refusal starts a fresh interval.
    let before_second_refusal = chrono::Utc::now().timestamp_millis();
    scan(refused + interval + 1).await?;
    assert_eq!((server.requests(&offer), server.requests(&upload)), (2, 0));
    let refused_again = chrono::Utc::now().timestamp_millis();
    scan(before_second_refusal + interval - 2_000).await?;
    assert_eq!((server.requests(&offer), server.requests(&upload)), (2, 0));

    // The backend reopens the replay. The next re-check offer is wanted,
    // and only then is the file uploaded.
    answer_offer(&server, game_id, "want");
    server.answer(
        &upload,
        200,
        &serde_json::json!({
            "outcome": "accepted",
            "digest": digest,
            "bytes": contents.len(),
        }),
    );
    scan(refused_again + interval + 1).await?;
    assert_eq!((server.requests(&offer), server.requests(&upload)), (3, 1));
    assert!(outbox.replay_uploaded(&digest)?);

    // Stored is final: no later scan asks again.
    scan(refused_again + 10 * interval).await?;
    assert_eq!((server.requests(&offer), server.requests(&upload)), (3, 1));
    let inventory = outbox.replay_inventory(10)?;
    assert_eq!(inventory.len(), 1);
    assert_eq!(inventory[0].state, "uploaded");

    std::fs::remove_dir_all(&directory)?;
    Ok(())
}

#[tokio::test]
async fn replay_offer_and_upload_downgrade_transient_errors_to_warn_and_keep_non_transient_errors()
-> Result<(), Box<dyn std::error::Error>> {
    let directory = std::env::temp_dir().join(format!("scout-replay-err-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&directory)?;
    let game_id = "5565990955";
    let replay = directory.join(format!("NA1-{game_id}.rofl"));
    let contents = b"scout replay fixture";
    std::fs::write(&replay, contents)?;
    let digest = replay_sha256(replay.clone()).await?;

    let server = MockLcu::start().await?;
    let offer_path = format!("/api/scout-client/v1/replays/{game_id}/offer");
    let upload_path = format!("/api/scout-client/v1/replays/{game_id}");
    let backend = ScoutBackendClient::new(&server.origin())?;
    let outbox = ObservationOutbox::open(directory.join("outbox.db"))?;
    let credential = DeviceCredential {
        device_id: Uuid::new_v4(),
        token: "token".to_owned(),
    };
    let diagnostics = Diagnostics::in_memory();
    let candidate = ReplayCandidate {
        game_id,
        platform_id: Some("NA1"),
        digest: &digest,
        path: &replay,
        bytes: contents.len() as u64,
    };

    // offer_replay: transient 502 -> Warn/Deferred; non-transient 500 -> Error/Failed.
    server.answer(&offer_path, 502, &serde_json::json!("Bad Gateway"));
    assert!(matches!(
        offer_replay(&backend, &outbox, &credential, &diagnostics, &candidate).await?,
        ReplayOfferOutcome::Unresolved(_)
    ));
    server.answer(&offer_path, 500, &serde_json::json!("Server Error"));
    assert!(matches!(
        offer_replay(&backend, &outbox, &credential, &diagnostics, &candidate).await?,
        ReplayOfferOutcome::Unresolved(_)
    ));

    // upload_replay: offer returns want, then upload gets 502 -> Warn/Deferred,
    // and 500 -> Error/Failed.
    answer_offer(&server, game_id, "want");
    server.answer(&upload_path, 502, &serde_json::json!("Bad Gateway"));
    assert!(matches!(
        deliver_replay(&backend, &outbox, &credential, &diagnostics, &candidate).await?,
        ReplayDelivery::Unresolved(_)
    ));
    server.answer(&upload_path, 500, &serde_json::json!("Server Error"));
    assert!(matches!(
        deliver_replay(&backend, &outbox, &credential, &diagnostics, &candidate).await?,
        ReplayDelivery::Unresolved(_)
    ));

    let recorded: Vec<_> = diagnostics
        .events()
        .into_iter()
        .filter(|event| event.level >= DiagnosticLevel::Warn)
        .map(|event| (event.operation, event.level, event.outcome, event.status))
        .collect();
    assert_eq!(
        recorded,
        [
            (
                "offer_replay",
                DiagnosticLevel::Warn,
                DiagnosticOutcome::Deferred,
                Some(502)
            ),
            (
                "offer_replay",
                DiagnosticLevel::Error,
                DiagnosticOutcome::Failed,
                Some(500)
            ),
            (
                "upload_replay",
                DiagnosticLevel::Warn,
                DiagnosticOutcome::Deferred,
                Some(502)
            ),
            (
                "upload_replay",
                DiagnosticLevel::Error,
                DiagnosticOutcome::Failed,
                Some(500)
            ),
        ]
    );

    drop(outbox);
    std::fs::remove_dir_all(&directory)?;
    Ok(())
}

#[tokio::test]
async fn replay_digests_are_lowercase_sha256_hex() -> Result<(), Box<dyn std::error::Error>> {
    let path = std::env::temp_dir().join(format!("scout-replay-{}.rofl", Uuid::new_v4()));
    std::fs::write(&path, b"scout replay fixture")?;
    let digest = replay_sha256(path.clone()).await;
    std::fs::remove_file(&path)?;

    assert_eq!(
        digest?,
        "f19101066a2b69c3f27c11a55b3b9dc753e5ede5feccb37e41170ea6dcdfb33f"
    );
    Ok(())
}
