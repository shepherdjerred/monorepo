use std::fs;

use rusqlite::Connection;

use super::super::tests::{now, temporary_database};
use super::super::{ObservationOutbox, SCHEMA};
use super::REPLAY_REJECTION_RECHECK_MILLIS;

/// Backdate a rejection as if the server had answered `hours` ago.
fn age_rejection(path: &std::path::Path, digest: &str, hours: i64) -> rusqlite::Result<()> {
    Connection::open(path)?.execute(
        "UPDATE rejected_replay SET rejected_at = datetime('now', ?2) WHERE digest = ?1",
        rusqlite::params![digest, format!("-{hours} hours")],
    )?;
    Ok(())
}

#[test]
fn a_revisitable_rejection_is_reoffered_after_the_recheck_interval_and_not_before()
-> Result<(), Box<dyn std::error::Error>> {
    let path = temporary_database();
    let outbox = ObservationOutbox::open(&path)?;
    // Upload refusals and "never" offers are the server's judgment of the
    // match, which it can reopen.
    for (digest, status) in [("bad-request", 400), ("forbidden", 403), ("never", 409)] {
        // Read before storing `rejected_at`, which is kept to the second.
        let just_before = now() + REPLAY_REJECTION_RECHECK_MILLIS - 2_000;
        outbox.mark_replay_rejected(digest, "1", status)?;
        let file = format!("{digest}.rofl");
        outbox.mark_replay_file_handled(&file, 100, 1, digest)?;
        assert!(outbox.replay_handled(digest, just_before)?, "{digest}");
        assert!(
            outbox.replay_file_handled(&file, 100, 1, just_before)?,
            "{digest}"
        );
        // Once the interval lapses, neither the digest nor the cached file
        // identity keeps the scan from offering it again.
        let after = now() + REPLAY_REJECTION_RECHECK_MILLIS + 1;
        assert!(!outbox.replay_handled(digest, after)?, "{digest}");
        assert!(
            !outbox.replay_file_handled(&file, 100, 1, after)?,
            "{digest}"
        );
    }
    fs::remove_file(path)?;
    Ok(())
}

#[test]
fn a_repeat_refusal_restarts_the_recheck_interval() -> Result<(), Box<dyn std::error::Error>> {
    let path = temporary_database();
    let outbox = ObservationOutbox::open(&path)?;
    outbox.mark_replay_rejected("never", "1", 409)?;
    outbox.mark_replay_file_handled("never.rofl", 100, 1, "never")?;
    age_rejection(&path, "never", 25)?;
    assert!(!outbox.replay_handled("never", now())?);
    assert!(!outbox.replay_file_handled("never.rofl", 100, 1, now())?);

    // The re-check offer is refused again: the rejection stands for
    // another full interval from this answer.
    let just_before = now() + REPLAY_REJECTION_RECHECK_MILLIS - 2_000;
    outbox.mark_replay_rejected("never", "1", 409)?;
    assert!(outbox.replay_handled("never", just_before)?);
    assert!(outbox.replay_file_handled("never.rofl", 100, 1, just_before)?);
    assert!(!outbox.replay_handled("never", now() + REPLAY_REJECTION_RECHECK_MILLIS + 1)?);
    fs::remove_file(path)?;
    Ok(())
}

#[test]
fn a_file_too_large_or_not_a_replay_is_never_reoffered() -> Result<(), Box<dyn std::error::Error>> {
    let path = temporary_database();
    let outbox = ObservationOutbox::open(&path)?;
    let much_later = now() + 3_650 * REPLAY_REJECTION_RECHECK_MILLIS;
    for (digest, status) in [("too-large", 413), ("not-a-replay", 415)] {
        outbox.mark_replay_rejected(digest, "1", status)?;
        let file = format!("{digest}.rofl");
        outbox.mark_replay_file_handled(&file, 100, 1, digest)?;
        age_rejection(&path, digest, 24 * 3_650)?;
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
fn a_rechecked_replay_reports_only_its_latest_state() -> Result<(), Box<dyn std::error::Error>> {
    let path = temporary_database();
    let outbox = ObservationOutbox::open(&path)?;
    outbox.mark_replay_rejected("stored-later", "1", 409)?;
    outbox.mark_replay_rejected("deferred-later", "2", 400)?;
    // On re-check the server wanted one and could not yet take the other.
    outbox.mark_replay_uploaded("stored-later", "1")?;
    outbox.record_replay_deferral("deferred-later", "2")?;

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
    assert!(!outbox.replay_handled("deferred-later", now())?);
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
    assert!(!outbox.replay_handled("old-deferred", now())?);
    assert!(!outbox.replay_file_handled("old.rofl", 100, 1, now())?);
    assert!(outbox.replay_handled("invalid", now())?);
    outbox.mark_replay_rejected("new-validation-rejection", "3", 409)?;
    let reopened = ObservationOutbox::open(&path)?;
    assert!(reopened.replay_handled("new-validation-rejection", now())?);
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
        assert!(!outbox.replay_handled(digest, now())?, "{digest}");
    }
    assert!(!outbox.replay_file_handled("compression.rofl", 100, 1, now())?);
    assert!(outbox.replay_handled("too-large", now())?);
    assert!(outbox.replay_file_handled("too-large.rofl", 100, 1, now())?);
    // A rejection under the corrected validator is final again.
    outbox.mark_replay_rejected("compression", "1", 400)?;
    let reopened = ObservationOutbox::open(&path)?;
    assert!(reopened.replay_handled("compression", now())?);
    fs::remove_file(path)?;
    Ok(())
}

#[test]
fn replay_deferral_backoff_never_turns_into_a_terminal_receipt()
-> Result<(), Box<dyn std::error::Error>> {
    let path = temporary_database();
    let outbox = ObservationOutbox::open(&path)?;
    for attempt in 1..=20 {
        assert_eq!(outbox.record_replay_deferral("waiting", "1")?, attempt);
    }
    assert!(!outbox.replay_handled("waiting", now())?);
    assert!(!outbox.replay_retry_due("waiting", now())?);
    assert!(outbox.replay_retry_due("waiting", now() + 3_600_001)?);
    fs::remove_file(path)?;
    Ok(())
}

#[test]
fn the_inventory_reports_one_state_per_replay() -> Result<(), Box<dyn std::error::Error>> {
    let path = temporary_database();
    let outbox = ObservationOutbox::open(&path)?;
    outbox.mark_replay_uploaded("digest-up", "game-1")?;
    outbox.mark_replay_rejected("digest-no", "game-2", 413)?;
    outbox.record_replay_deferral("digest-wait", "game-3")?;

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
    outbox.record_replay_deferral("digest-a", "game-1")?;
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
    assert_eq!(outbox.record_replay_deferral("digest-a", "game-1")?, 1);
    assert_eq!(outbox.record_replay_deferral("digest-a", "game-1")?, 2);
    assert_eq!(outbox.record_replay_deferral("digest-a", "game-1")?, 3);
    assert_eq!(outbox.replay_deferrals("digest-a")?, 3);

    // A second replay keeps its own tally.
    assert_eq!(outbox.record_replay_deferral("digest-b", "game-2")?, 1);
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
    outbox.record_replay_deferral("digest-a", "game-1")?;
    assert!(!outbox.replay_handled("digest-a", now())?);
    let _ = std::fs::remove_file(&path);
    Ok(())
}
