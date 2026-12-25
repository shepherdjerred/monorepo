use std::fs;

use rusqlite::{Connection, named_params};

use super::super::tests::{NOW, temporary_database};
use super::super::{ObservationOutbox, SCHEMA};
use super::{NOW_TEXT_SQL, REPLAY_REJECTION_RECHECK_MILLIS};

/// The answers the server can revisit: upload refusals, and "never" offers.
const REVISITABLE: [(&str, u16); 3] = [("bad-request", 400), ("forbidden", 403), ("never", 409)];

#[test]
fn a_revisitable_rejection_is_reoffered_at_the_recheck_interval_and_not_before()
-> Result<(), Box<dyn std::error::Error>> {
    let path = temporary_database();
    let outbox = ObservationOutbox::open(&path)?;
    let lapse = NOW + REPLAY_REJECTION_RECHECK_MILLIS;
    for (digest, status) in REVISITABLE {
        outbox.mark_replay_rejected(digest, "1", status, NOW)?;
        let file = format!("{digest}.rofl");
        outbox.mark_replay_file_handled(&file, 100, 1, digest)?;
        // Once the interval lapses, neither the digest nor the cached file
        // identity keeps the scan from offering it again.
        for (at, stands) in [
            (NOW, true),
            (lapse - 1, true),
            (lapse, false),
            (lapse + 1, false),
        ] {
            assert_eq!(
                outbox.replay_handled(digest, at)?,
                stands,
                "{digest} at {at}"
            );
            assert_eq!(
                outbox.replay_file_handled(&file, 100, 1, at)?,
                stands,
                "{digest} at {at}"
            );
        }
    }
    fs::remove_file(path)?;
    Ok(())
}

#[test]
fn a_repeat_refusal_restarts_the_recheck_interval() -> Result<(), Box<dyn std::error::Error>> {
    let path = temporary_database();
    let outbox = ObservationOutbox::open(&path)?;
    outbox.mark_replay_rejected("never", "1", 409, NOW)?;
    outbox.mark_replay_file_handled("never.rofl", 100, 1, "never")?;
    let recheck = NOW + REPLAY_REJECTION_RECHECK_MILLIS + 3_600_250;
    assert!(!outbox.replay_handled("never", recheck)?);
    assert!(!outbox.replay_file_handled("never.rofl", 100, 1, recheck)?);

    // The re-check offer is refused again: the rejection stands for
    // another full interval from this answer.
    outbox.mark_replay_rejected("never", "1", 409, recheck)?;
    let lapse = recheck + REPLAY_REJECTION_RECHECK_MILLIS;
    assert!(outbox.replay_handled("never", lapse - 1)?);
    assert!(outbox.replay_file_handled("never.rofl", 100, 1, lapse - 1)?);
    assert!(!outbox.replay_handled("never", lapse)?);
    fs::remove_file(path)?;
    Ok(())
}

#[test]
fn a_file_too_large_or_not_a_replay_is_never_reoffered() -> Result<(), Box<dyn std::error::Error>> {
    let path = temporary_database();
    let outbox = ObservationOutbox::open(&path)?;
    let much_later = NOW + 3_650 * REPLAY_REJECTION_RECHECK_MILLIS;
    for (digest, status) in [("too-large", 413), ("not-a-replay", 415)] {
        outbox.mark_replay_rejected(digest, "1", status, NOW)?;
        let file = format!("{digest}.rofl");
        outbox.mark_replay_file_handled(&file, 100, 1, digest)?;
        assert!(outbox.replay_handled(digest, much_later)?, "{digest}");
        assert!(
            outbox.replay_file_handled(&file, 100, 1, much_later)?,
            "{digest}"
        );
    }
    fs::remove_file(path)?;
    Ok(())
}

#[test]
fn a_deferral_is_retried_at_its_backoff_and_not_before() -> Result<(), Box<dyn std::error::Error>> {
    let path = temporary_database();
    let outbox = ObservationOutbox::open(&path)?;
    let mut deferred_at = NOW;
    // The delay grows by 30 seconds an attempt and stops at an hour.
    for attempt in 1..=121 {
        outbox.record_replay_deferral("waiting", "1", deferred_at)?;
        let due = deferred_at + (30_000 * attempt).min(3_600_000);
        assert!(!outbox.replay_retry_due("waiting", due - 1)?, "{attempt}");
        assert!(outbox.replay_retry_due("waiting", due)?, "{attempt}");
        assert!(outbox.replay_retry_due("waiting", due + 1)?, "{attempt}");
        deferred_at = due + 7;
    }
    fs::remove_file(path)?;
    Ok(())
}

#[test]
fn every_millisecond_survives_storage() -> Result<(), Box<dyn std::error::Error>> {
    let connection = Connection::open_in_memory()?;
    let mut statement = connection.prepare(&format!(
        "SELECT CAST(ROUND(unixepoch({NOW_TEXT_SQL}, 'subsec') * 1000) AS INTEGER),
                unixepoch({NOW_TEXT_SQL})"
    ))?;
    for now_millis in NOW..NOW + 1_000 {
        let (millis, seconds): (i64, i64) = statement
            .query_row(named_params! { ":now_millis": now_millis }, |row| {
                Ok((row.get(0)?, row.get(1)?))
            })?;
        assert_eq!(millis, now_millis);
        // How a build from before the milliseconds reads the same row.
        assert_eq!(seconds, now_millis / 1_000);
    }
    Ok(())
}

/// The replay tables of the last build that stored whole seconds, on a device
/// whose one-time migrations had run, with the text that build wrote.
const WHOLE_SECOND_DATABASE: &str = "
    CREATE TABLE client_migration (id TEXT PRIMARY KEY);
    INSERT INTO client_migration (id) VALUES
      ('reoffer-evidence-deferrals-v1'), ('reoffer-replay-validator-rejections-v1');
    CREATE TABLE rejected_replay (
      digest TEXT PRIMARY KEY, game_id TEXT NOT NULL, status_code INTEGER NOT NULL,
      rejected_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE deferred_replay (
      digest TEXT PRIMARY KEY, game_id TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      first_deferred_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_deferred_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    INSERT INTO rejected_replay VALUES
      ('refused', '1', 403, '2023-11-14 22:13:20'), ('too-large', '2', 413, '2023-11-14 22:13:20');
    INSERT INTO deferred_replay VALUES
      ('waiting', '3', 4, '2023-11-14 22:00:00', '2023-11-14 22:13:20');";

#[test]
fn receipts_an_older_build_stored_keep_their_time() -> Result<(), Box<dyn std::error::Error>> {
    // 2023-11-14 22:13:20 UTC, the time the old rows hold.
    const STORED: i64 = 1_700_000_000_000;
    let path = temporary_database();
    let connection = Connection::open(&path)?;
    connection.execute_batch(WHOLE_SECOND_DATABASE)?;
    drop(connection);

    // The second open finds the rows as the first left them.
    for _ in 0..2 {
        let outbox = ObservationOutbox::open(&path)?;
        assert_eq!(outbox.replay_inventory(10)?.len(), 3);
        let lapse = STORED + REPLAY_REJECTION_RECHECK_MILLIS;
        assert!(outbox.replay_handled("refused", lapse - 1)?);
        assert!(!outbox.replay_handled("refused", lapse)?);
        assert!(outbox.replay_handled("too-large", 10 * lapse)?);
        assert_eq!(outbox.replay_deferrals("waiting")?, 4);
        assert!(!outbox.replay_retry_due("waiting", STORED + 119_999)?);
        assert!(outbox.replay_retry_due("waiting", STORED + 120_000)?);
    }

    // A new answer replaces the old time, to the millisecond.
    let outbox = ObservationOutbox::open(&path)?;
    let answered = STORED + REPLAY_REJECTION_RECHECK_MILLIS + 456;
    outbox.mark_replay_rejected("refused", "1", 403, answered)?;
    assert!(outbox.replay_handled("refused", answered + REPLAY_REJECTION_RECHECK_MILLIS - 1)?);
    assert!(!outbox.replay_handled("refused", answered + REPLAY_REJECTION_RECHECK_MILLIS)?);
    assert_eq!(outbox.record_replay_deferral("waiting", "3", answered)?, 5);
    assert!(!outbox.replay_retry_due("waiting", answered + 149_999)?);
    assert!(outbox.replay_retry_due("waiting", answered + 150_000)?);
    fs::remove_file(path)?;
    Ok(())
}

#[test]
fn a_rechecked_replay_reports_only_its_latest_state() -> Result<(), Box<dyn std::error::Error>> {
    let path = temporary_database();
    let outbox = ObservationOutbox::open(&path)?;
    outbox.mark_replay_rejected("stored-later", "1", 409, NOW)?;
    outbox.mark_replay_rejected("deferred-later", "2", 400, NOW)?;
    // On re-check the server wanted one and could not yet take the other.
    outbox.mark_replay_uploaded("stored-later", "1")?;
    outbox.record_replay_deferral("deferred-later", "2", NOW)?;

    let inventory = outbox.replay_inventory(100)?;
    let states: Vec<_> = inventory
        .iter()
        .map(|row| (row.digest.as_str(), row.state.as_str()))
        .collect();
    assert_eq!(states.len(), 2);
    assert!(states.contains(&("stored-later", "uploaded")));
    assert!(states.contains(&("deferred-later", "deferred")));
    // Deferred is not settled: it waits on its own backoff, not the
    // rejection's re-check interval.
    assert!(!outbox.replay_handled("deferred-later", NOW)?);
    fs::remove_file(path)?;
    Ok(())
}

#[test]
fn legacy_missing_evidence_rejections_are_reoffered_only_once()
-> Result<(), Box<dyn std::error::Error>> {
    let path = temporary_database();
    let connection = Connection::open(&path)?;
    connection.execute_batch(SCHEMA)?;
    connection.execute_batch("INSERT INTO rejected_replay (digest, game_id, status_code) VALUES ('old-deferred', '1', 409), ('invalid', '2', 413);
        INSERT INTO handled_replay_file (path, bytes, modified_at_millis, digest) VALUES ('old.rofl', 100, 1, 'old-deferred');")?;
    drop(connection);
    let outbox = ObservationOutbox::open(&path)?;
    assert!(!outbox.replay_handled("old-deferred", NOW)?);
    assert!(!outbox.replay_file_handled("old.rofl", 100, 1, NOW)?);
    assert!(outbox.replay_handled("invalid", NOW)?);
    outbox.mark_replay_rejected("new-validation-rejection", "3", 409, NOW)?;
    let reopened = ObservationOutbox::open(&path)?;
    assert!(reopened.replay_handled("new-validation-rejection", NOW)?);
    fs::remove_file(path)?;
    Ok(())
}

#[test]
fn replays_the_old_validator_refused_are_reoffered_only_once()
-> Result<(), Box<dyn std::error::Error>> {
    let path = temporary_database();
    let connection = Connection::open(&path)?;
    connection.execute_batch(SCHEMA)?;
    connection.execute_batch("CREATE TABLE IF NOT EXISTS client_migration (id TEXT PRIMARY KEY);
        INSERT INTO client_migration (id) VALUES ('reoffer-evidence-deferrals-v1');
        INSERT INTO rejected_replay (digest, game_id, status_code) VALUES ('compression', '1', 400), ('participant', '2', 403), ('never', '3', 409), ('too-large', '4', 413);
        INSERT INTO handled_replay_file (path, bytes, modified_at_millis, digest) VALUES ('compression.rofl', 100, 1, 'compression'), ('too-large.rofl', 100, 1, 'too-large');")?;
    drop(connection);
    let outbox = ObservationOutbox::open(&path)?;
    for digest in ["compression", "participant", "never"] {
        assert!(!outbox.replay_handled(digest, NOW)?, "{digest}");
    }
    assert!(!outbox.replay_file_handled("compression.rofl", 100, 1, NOW)?);
    assert!(outbox.replay_handled("too-large", NOW)?);
    assert!(outbox.replay_file_handled("too-large.rofl", 100, 1, NOW)?);
    // A rejection under the corrected validator is final again.
    outbox.mark_replay_rejected("compression", "1", 400, NOW)?;
    let reopened = ObservationOutbox::open(&path)?;
    assert!(reopened.replay_handled("compression", NOW)?);
    fs::remove_file(path)?;
    Ok(())
}

#[test]
fn replay_deferral_backoff_never_turns_into_a_terminal_receipt()
-> Result<(), Box<dyn std::error::Error>> {
    let path = temporary_database();
    let outbox = ObservationOutbox::open(&path)?;
    for attempt in 1..=20 {
        assert_eq!(outbox.record_replay_deferral("waiting", "1", NOW)?, attempt);
    }
    assert!(!outbox.replay_handled("waiting", NOW)?);
    assert!(!outbox.replay_retry_due("waiting", NOW)?);
    assert!(outbox.replay_retry_due("waiting", NOW + 3_600_001)?);
    fs::remove_file(path)?;
    Ok(())
}

#[test]
fn the_inventory_reports_one_state_per_replay() -> Result<(), Box<dyn std::error::Error>> {
    let path = temporary_database();
    let outbox = ObservationOutbox::open(&path)?;
    outbox.mark_replay_uploaded("digest-up", "game-1")?;
    outbox.mark_replay_rejected("digest-no", "game-2", 413, NOW)?;
    outbox.record_replay_deferral("digest-wait", "game-3", NOW)?;

    let inventory = outbox.replay_inventory(100)?;
    let state = |digest: &str| {
        inventory
            .iter()
            .find(|row| row.digest == digest)
            .map(|row| row.state.clone())
    };
    assert_eq!(state("digest-up"), Some("uploaded".to_owned()));
    assert_eq!(state("digest-no"), Some("rejected".to_owned()));
    assert_eq!(state("digest-wait"), Some("deferred".to_owned()));
    assert_eq!(inventory.len(), 3);

    let _ = std::fs::remove_file(&path);
    Ok(())
}

#[test]
fn a_settled_replay_is_not_also_reported_as_waiting() -> Result<(), Box<dyn std::error::Error>> {
    // A replay is deferred before it is finally accepted, so both rows
    // exist. Reporting it twice would tell the server two different things
    // about one file.
    let path = temporary_database();
    let outbox = ObservationOutbox::open(&path)?;
    outbox.record_replay_deferral("digest-a", "game-1", NOW)?;
    outbox.mark_replay_uploaded("digest-a", "game-1")?;

    let inventory = outbox.replay_inventory(100)?;
    assert_eq!(inventory.len(), 1);
    assert_eq!(inventory[0].state, "uploaded");

    let _ = std::fs::remove_file(&path);
    Ok(())
}

#[test]
fn deferrals_accumulate_per_replay() -> Result<(), Box<dyn std::error::Error>> {
    let path = temporary_database();
    let outbox = ObservationOutbox::open(&path)?;

    assert_eq!(outbox.replay_deferrals("digest-a")?, 0);
    assert_eq!(outbox.record_replay_deferral("digest-a", "game-1", NOW)?, 1);
    assert_eq!(outbox.record_replay_deferral("digest-a", "game-1", NOW)?, 2);
    assert_eq!(outbox.record_replay_deferral("digest-a", "game-1", NOW)?, 3);
    assert_eq!(outbox.replay_deferrals("digest-a")?, 3);

    // A second replay keeps its own tally.
    assert_eq!(outbox.record_replay_deferral("digest-b", "game-2", NOW)?, 1);
    assert_eq!(outbox.replay_deferrals("digest-a")?, 3);

    let _ = std::fs::remove_file(&path);
    Ok(())
}

#[test]
fn a_deferred_replay_is_not_recorded_as_handled() -> Result<(), Box<dyn std::error::Error>> {
    // Deferral means "ask again later", so the durable receipts that would
    // stop a retry must stay empty.
    let path = temporary_database();
    let outbox = ObservationOutbox::open(&path)?;
    outbox.record_replay_deferral("digest-a", "game-1", NOW)?;
    assert!(!outbox.replay_handled("digest-a", NOW)?);
    let _ = std::fs::remove_file(&path);
    Ok(())
}
