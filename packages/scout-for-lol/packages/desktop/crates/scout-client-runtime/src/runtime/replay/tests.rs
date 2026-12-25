use super::*;
use std::path::{Path, PathBuf};

use scout_client_core::diagnostics::DiagnosticLevel;
use scout_client_core::diagnostics::DiagnosticOutcome;
use scout_client_core::outbox::REPLAY_REJECTION_RECHECK_MILLIS;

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

const GAME_ID: &str = "5565990955";
const CONTENTS: &[u8] = b"scout replay fixture";

/// A replay directory holding one finished file, and the mock backend that
/// scans of it talk to.
struct ReplayFixture {
    directory: PathBuf,
    replay: PathBuf,
    digest: String,
    offer: String,
    upload: String,
    server: MockLcu,
    backend: ScoutBackendClient,
    outbox: ObservationOutbox,
    credential: DeviceCredential,
    diagnostics: Diagnostics,
}

impl ReplayFixture {
    async fn start() -> Result<Self, Box<dyn std::error::Error>> {
        let directory = std::env::temp_dir().join(format!("scout-recheck-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&directory)?;
        let replay = directory.join(format!("NA1-{GAME_ID}.rofl"));
        std::fs::write(&replay, CONTENTS)?;
        // Only a file left alone for 30 seconds is a finished replay.
        std::fs::File::options()
            .write(true)
            .open(&replay)?
            .set_modified(std::time::SystemTime::now() - Duration::from_secs(60))?;
        let server = MockLcu::start().await?;
        Ok(Self {
            digest: replay_sha256(replay.clone()).await?,
            replay,
            offer: format!("/api/scout-client/v1/replays/{GAME_ID}/offer"),
            upload: format!("/api/scout-client/v1/replays/{GAME_ID}"),
            backend: ScoutBackendClient::new(&server.origin())?,
            server,
            outbox: ObservationOutbox::open(directory.join("outbox.db"))?,
            credential: DeviceCredential {
                device_id: Uuid::new_v4(),
                token: "token".to_owned(),
            },
            diagnostics: Diagnostics::in_memory(),
            directory,
        })
    }

    async fn scan(&self, clock: &ReplayClock<'_>) -> Result<(), Box<dyn std::error::Error>> {
        for entry in std::fs::read_dir(&self.directory)? {
            scan_replay_entry(
                &self.backend,
                &self.outbox,
                &self.credential,
                &self.diagnostics,
                &entry?,
                clock,
            )
            .await?;
        }
        Ok(())
    }

    async fn scan_at(&self, now_millis: i64) -> Result<(), Box<dyn std::error::Error>> {
        self.scan(&move || now_millis).await
    }

    fn candidate(&self) -> ReplayCandidate<'_> {
        ReplayCandidate {
            game_id: GAME_ID,
            platform_id: Some("NA1"),
            digest: &self.digest,
            path: &self.replay,
            bytes: CONTENTS.len() as u64,
        }
    }

    async fn offer_is_unresolved(&self) -> Result<bool, String> {
        let outcome = offer_replay(
            &self.backend,
            &self.outbox,
            &self.credential,
            &self.diagnostics,
            &self.candidate(),
            &|| NOW,
        )
        .await?;
        Ok(matches!(outcome, ReplayOfferOutcome::Unresolved(_)))
    }

    async fn delivery_is_unresolved(&self) -> Result<bool, String> {
        let outcome = deliver_replay(
            &self.backend,
            &self.outbox,
            &self.credential,
            &self.diagnostics,
            &self.candidate(),
            &|| NOW,
        )
        .await?;
        Ok(matches!(outcome, ReplayDelivery::Unresolved(_)))
    }

    /// Offers and uploads the backend has received.
    fn requests(&self) -> (usize, usize) {
        (
            self.server.requests(&self.offer),
            self.server.requests(&self.upload),
        )
    }

    fn remove(self) -> std::io::Result<()> {
        drop(self.outbox);
        std::fs::remove_dir_all(&self.directory)
    }
}

/// A fixed clock off a whole second, so a time cut to seconds shows.
const NOW: i64 = 1_700_000_000_987;

#[tokio::test]
async fn a_lapsed_rejection_is_offered_again_and_uploaded_only_when_wanted()
-> Result<(), Box<dyn std::error::Error>> {
    let fixture = ReplayFixture::start().await?;
    let interval = REPLAY_REJECTION_RECHECK_MILLIS;

    // The backend has not deployed its reopen yet: the offer is refused.
    answer_offer(&fixture.server, GAME_ID, "never");
    fixture.scan_at(NOW).await?;
    assert_eq!(fixture.requests(), (1, 0));

    // Within the interval the file is settled without a request.
    fixture.scan_at(NOW).await?;
    fixture.scan_at(NOW + interval - 1).await?;
    assert_eq!(fixture.requests(), (1, 0));

    // Once it lapses the scan asks again — the offer only, no bytes — and
    // a repeat refusal starts a fresh interval.
    fixture.scan_at(NOW + interval).await?;
    assert_eq!(fixture.requests(), (2, 0));
    fixture.scan_at(NOW + 2 * interval - 1).await?;
    assert_eq!(fixture.requests(), (2, 0));

    // The backend reopens the replay. The next re-check offer is wanted,
    // and only then is the file uploaded.
    answer_offer(&fixture.server, GAME_ID, "want");
    fixture.server.answer(
        &fixture.upload,
        200,
        &serde_json::json!({
            "outcome": "accepted",
            "digest": fixture.digest,
            "bytes": CONTENTS.len(),
        }),
    );
    fixture.scan_at(NOW + 2 * interval).await?;
    assert_eq!(fixture.requests(), (3, 1));
    assert!(fixture.outbox.replay_uploaded(&fixture.digest)?);

    // Stored is final: no later scan asks again.
    fixture.scan_at(NOW + 10 * interval).await?;
    assert_eq!(fixture.requests(), (3, 1));
    let inventory = fixture.outbox.replay_inventory(10)?;
    assert_eq!(inventory.len(), 1);
    assert_eq!(inventory[0].state, "uploaded");

    fixture.remove()?;
    Ok(())
}

#[tokio::test]
async fn a_deferred_offer_is_repeated_when_its_backoff_ends()
-> Result<(), Box<dyn std::error::Error>> {
    let fixture = ReplayFixture::start().await?;
    answer_offer(&fixture.server, GAME_ID, "later");
    fixture.scan_at(NOW).await?;
    fixture.scan_at(NOW + 29_999).await?;
    assert_eq!(fixture.requests(), (1, 0));
    fixture.scan_at(NOW + 30_000).await?;
    assert_eq!(fixture.requests(), (2, 0));
    fixture.remove()?;
    Ok(())
}

#[tokio::test]
async fn a_rejection_after_a_long_upload_stands_from_the_answer_not_the_scan()
-> Result<(), Box<dyn std::error::Error>> {
    const UPLOAD_MILLIS: i64 = 2 * 60 * 60 * 1000 + 321;
    let fixture = ReplayFixture::start().await?;
    answer_offer(&fixture.server, GAME_ID, "want");
    fixture
        .server
        .answer(&fixture.upload, 403, &serde_json::json!("Forbidden"));

    // Two hours pass on this clock while the file is being sent.
    fixture
        .scan(&|| {
            if fixture.requests().1 == 0 {
                NOW
            } else {
                NOW + UPLOAD_MILLIS
            }
        })
        .await?;
    assert_eq!(fixture.requests(), (1, 1));

    let lapse = NOW + UPLOAD_MILLIS + REPLAY_REJECTION_RECHECK_MILLIS;
    fixture.scan_at(lapse - 1).await?;
    assert_eq!(fixture.requests(), (1, 1));
    fixture.scan_at(lapse).await?;
    assert_eq!(fixture.requests(), (2, 2));
    fixture.remove()?;
    Ok(())
}

#[tokio::test]
async fn replay_offer_and_upload_downgrade_transient_errors_to_warn_and_keep_non_transient_errors()
-> Result<(), Box<dyn std::error::Error>> {
    let fixture = ReplayFixture::start().await?;
    let server = &fixture.server;

    // offer_replay: transient 502 -> Warn/Deferred; non-transient 500 -> Error/Failed.
    server.answer(&fixture.offer, 502, &serde_json::json!("Bad Gateway"));
    assert!(fixture.offer_is_unresolved().await?);
    server.answer(&fixture.offer, 500, &serde_json::json!("Server Error"));
    assert!(fixture.offer_is_unresolved().await?);

    // upload_replay: offer returns want, then upload gets 502 -> Warn/Deferred,
    // and 500 -> Error/Failed.
    answer_offer(server, GAME_ID, "want");
    server.answer(&fixture.upload, 502, &serde_json::json!("Bad Gateway"));
    assert!(fixture.delivery_is_unresolved().await?);
    server.answer(&fixture.upload, 500, &serde_json::json!("Server Error"));
    assert!(fixture.delivery_is_unresolved().await?);

    let recorded: Vec<_> = fixture
        .diagnostics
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

    fixture.remove()?;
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
