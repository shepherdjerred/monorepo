//! Durable SQLite outbox for at-least-once observation delivery.
//!
//! This file opens the database and brings its schema up to date. What the
//! database holds is split by concern: `queue` (observations awaiting
//! delivery), `context` (end-of-game evidence), `lobby` (which lobby a game
//! came from), `replay` (replay receipts), `recovery` (missed games), and
//! `clash` (refused Clash reads).

use std::path::{Path, PathBuf};

use rusqlite::{Connection, TransactionBehavior};
use thiserror::Error;

mod clash;
mod context;
mod lobby;
mod queue;
mod recovery;
mod replay;
pub use clash::RefusedClashRead;
pub use context::PendingGameTiming;
pub use lobby::LobbyBinding;
pub use queue::PendingObservation;
pub use recovery::RecoveryGame;
pub use replay::{REPLAY_REJECTION_RECHECK_MILLIS, ReplayInventoryRow};

use crate::protocol::ProtocolError;

/// SQLite-backed at-least-once queue.
#[derive(Debug, Clone)]
pub struct ObservationOutbox {
    path: PathBuf,
}

impl ObservationOutbox {
    /// Open or create an outbox and apply its idempotent schema.
    ///
    /// # Errors
    ///
    /// Returns [`OutboxError::Sqlite`] if the database cannot be opened or
    /// migrated.
    pub fn open(path: impl AsRef<Path>) -> Result<Self, OutboxError> {
        let outbox = Self {
            path: path.as_ref().to_path_buf(),
        };
        let mut connection = outbox.connection()?;
        connection.execute_batch(SCHEMA)?;
        context::migrate(&mut connection)?;
        // Columns first: the partial index below is over `coalesce_key`, which
        // an outbox created by an older build does not have yet.
        add_missing_columns(&connection)?;
        connection.execute_batch(COALESCE_KEY_INDEX)?;
        connection.execute_batch(recovery::SCHEMA)?;
        recovery::migrate(&connection)?;
        connection.execute_batch(clash::SCHEMA)?;
        // Older builds permanently recorded a temporary lack of evidence as
        // HTTP 409. Re-offer those files once under the server's current policy.
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if transaction.execute(
            "INSERT OR IGNORE INTO client_migration (id) VALUES ('reoffer-evidence-deferrals-v1')",
            [],
        )? == 1
        {
            transaction.execute_batch("DELETE FROM handled_replay_file WHERE digest IN (SELECT digest FROM rejected_replay WHERE status_code = 409);
              DELETE FROM rejected_replay WHERE status_code = 409;")?;
        }
        // The backend's replay validator refused every replay from patch 16.21
        // on (a one-byte chunk tag it did not expect) and every remake (a
        // `LeaverFail` result), as uploads refused with 400 or 403 and as
        // offers answered "never" (kept as 409). The backend reopened those
        // rejections; offer each such file once more under its current rules.
        //
        // Already applied on most devices and kept so the rest converge. New
        // server-side reopens need no migration: revisitable rejections lapse
        // after `REPLAY_REJECTION_RECHECK_MILLIS` and are offered again.
        if transaction.execute(
            "INSERT OR IGNORE INTO client_migration (id) VALUES ('reoffer-replay-validator-rejections-v1')",
            [],
        )? == 1
        {
            transaction.execute_batch("DELETE FROM handled_replay_file WHERE digest IN (SELECT digest FROM rejected_replay WHERE status_code IN (400, 403, 409));
              DELETE FROM rejected_replay WHERE status_code IN (400, 403, 409);")?;
        }
        transaction.commit()?;
        Ok(outbox)
    }

    fn connection(&self) -> Result<Connection, OutboxError> {
        let connection = Connection::open(&self.path)?;
        connection.busy_timeout(std::time::Duration::from_secs(5))?;
        Ok(connection)
    }
}

/// Tables the outbox creates on open.
///
/// Every statement is idempotent, so this runs the same way against a new file
/// and against one an earlier build left behind.
const SCHEMA: &str = "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = FULL;
             CREATE TABLE IF NOT EXISTS client_migration (id TEXT PRIMARY KEY);
             CREATE TABLE IF NOT EXISTS observation_outbox (
               observation_id TEXT PRIMARY KEY,
               sequence INTEGER NOT NULL UNIQUE,
               body BLOB NOT NULL,
               coalesce_key TEXT,
               attempt_count INTEGER NOT NULL DEFAULT 0,
               created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
             );
             CREATE TABLE IF NOT EXISTS outbox_metadata (
               singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
               next_sequence INTEGER NOT NULL,
               sequence_synchronized INTEGER NOT NULL DEFAULT 0
                 CHECK (sequence_synchronized IN (0, 1))
             );
             CREATE TABLE IF NOT EXISTS uploaded_replay (
               digest TEXT PRIMARY KEY,
               game_id TEXT NOT NULL,
               uploaded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
             );
             CREATE TABLE IF NOT EXISTS rejected_replay (
               digest TEXT PRIMARY KEY,
               game_id TEXT NOT NULL,
               status_code INTEGER NOT NULL,
               rejected_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
             );
             CREATE TABLE IF NOT EXISTS deferred_replay (
               digest TEXT PRIMARY KEY,
               game_id TEXT NOT NULL,
               attempts INTEGER NOT NULL DEFAULT 0,
               first_deferred_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
               last_deferred_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
             );
             CREATE TABLE IF NOT EXISTS handled_replay_file (
               path TEXT PRIMARY KEY,
               bytes INTEGER NOT NULL,
               modified_at_millis INTEGER NOT NULL,
               digest TEXT NOT NULL,
               handled_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
             );";

/// Enforces one pending row per coalescing key, ignoring uncoalesced rows.
const COALESCE_KEY_INDEX: &str = "CREATE UNIQUE INDEX IF NOT EXISTS
             observation_outbox_coalesce_key
             ON observation_outbox(coalesce_key) WHERE coalesce_key IS NOT NULL;";

fn has_column(connection: &Connection, table: &str, column: &str) -> Result<bool, OutboxError> {
    let mut statement = connection.prepare(&format!("PRAGMA table_info({table})"))?;
    let mut columns = statement.query_map([], |row| row.get::<_, String>(1))?;
    columns.try_fold(false, |found, name| Ok(found || name? == column))
}

/// Add columns to tables an earlier build created without them.
///
/// `CREATE TABLE IF NOT EXISTS` leaves an existing table alone, so a column
/// added to [`SCHEMA`] after a release has to be backfilled here.
fn add_missing_columns(connection: &Connection) -> Result<(), OutboxError> {
    if !has_column(connection, "observation_outbox", "coalesce_key")? {
        connection.execute(
            "ALTER TABLE observation_outbox ADD COLUMN coalesce_key TEXT",
            [],
        )?;
    }
    if !has_column(connection, "outbox_metadata", "sequence_synchronized")? {
        connection.execute(
            "ALTER TABLE outbox_metadata ADD COLUMN sequence_synchronized INTEGER NOT NULL DEFAULT 0
             CHECK (sequence_synchronized IN (0, 1))",
            [],
        )?;
        // Older runtimes allocated observations only after a successful
        // check-in. A legacy metadata row therefore proves that this
        // device already learned its backend sequence floor.
        connection.execute("UPDATE outbox_metadata SET sequence_synchronized = 1", [])?;
    }
    Ok(())
}

/// Durable outbox failure.
#[derive(Debug, Error)]
pub enum OutboxError {
    /// SQLite operation failed.
    #[error("SQLite outbox failed: {0}")]
    Sqlite(#[from] rusqlite::Error),
    /// Observation failed protocol validation.
    #[error("observation failed validation: {0}")]
    Protocol(#[from] ProtocolError),
    /// Stored UUID is invalid.
    #[error("stored observation id is invalid: {0}")]
    Uuid(uuid::Error),
    /// Sequence could not be represented safely.
    #[error("outbox sequence is outside the supported range")]
    SequenceRange,
    /// A coalescing key must be short and non-empty.
    #[error("outbox coalescing key is invalid")]
    InvalidCoalesceKey,
    /// A retained end-game fragment must have a bounded game id.
    #[error("end-game fragment has an invalid game id")]
    InvalidGameId,
    /// Local game timing must contain a positive Unix timestamp.
    #[error("local game timing contains an invalid timestamp")]
    InvalidGameTimestamp,
    /// A remembered lobby must have an identity within the protocol bound.
    #[error("observed lobby has an invalid identity")]
    InvalidLobbyId,
    /// A retained end-game fragment exceeded the observation wire bound.
    #[error("end-game fragment contains {0} bytes, exceeding the wire limit")]
    FragmentTooLarge(usize),
}

#[cfg(test)]
mod tests {
    use std::fs;

    use serde_json::json;
    use uuid::Uuid;

    use crate::protocol::{ObservationEnvelope, ObservationKind};

    use super::{ObservationOutbox, PendingGameTiming};

    pub(super) fn temporary_database() -> std::path::PathBuf {
        std::env::temp_dir().join(format!("scout-outbox-{}.db", Uuid::new_v4()))
    }

    /// The wall clock: rejections are stamped by SQLite's `CURRENT_TIMESTAMP`.
    pub(super) fn now() -> i64 {
        chrono::Utc::now().timestamp_millis()
    }

    #[test]
    fn persists_and_acknowledges_in_sequence_order() -> Result<(), Box<dyn std::error::Error>> {
        let path = temporary_database();
        let outbox = ObservationOutbox::open(&path)?;
        let first = ObservationEnvelope::new(
            1,
            ObservationKind::Gameflow,
            "test",
            json!({ "phase": "Lobby" }),
        )?;
        let second = ObservationEnvelope::new(
            2,
            ObservationKind::Gameflow,
            "test",
            json!({ "phase": "InProgress" }),
        )?;
        outbox.enqueue(&second)?;
        outbox.enqueue(&first)?;
        let pending = outbox.pending(100)?;
        assert_eq!(pending.len(), 2);
        assert_eq!(outbox.pending_count()?, 2);
        assert_eq!(pending[0].sequence, 1);
        assert!(outbox.acknowledge(first.observation_id)?);
        assert_eq!(outbox.pending_count()?, 1);
        assert_eq!(outbox.pending(100)?.len(), 1);
        assert_eq!(outbox.next_sequence()?, 3);
        assert_eq!(outbox.next_sequence()?, 4);
        assert!(outbox.acknowledge(second.observation_id)?);
        assert_eq!(outbox.next_sequence()?, 5);
        assert!(!outbox.replay_handled("rejected-digest", now())?);
        outbox.mark_replay_rejected("rejected-digest", "12345", 403)?;
        assert!(outbox.replay_handled("rejected-digest", now())?);
        assert!(!outbox.replay_file_handled("/replays/12345.rofl", 12, 34, now())?);
        outbox.mark_replay_file_handled("/replays/12345.rofl", 12, 34, "rejected-digest")?;
        assert!(outbox.replay_file_handled("/replays/12345.rofl", 12, 34, now())?);
        assert!(!outbox.replay_file_handled("/replays/12345.rofl", 13, 34, now())?);
        assert!(!outbox.replay_file_handled("/replays/12345.rofl", 12, 35, now())?);
        outbox.remember_end_of_game("observer", "12345", br#"{"gameId":12345}"#)?;
        outbox.remember_game_start("observer", "12345", 1_000)?;
        outbox.remember_game_start("observer", "12345", 1_250)?;
        outbox.remember_game_end("observer", "12345", 5_000)?;
        outbox.remember_game_start("observer", "12345", 1_500)?;
        drop(outbox);
        let outbox = ObservationOutbox::open(&path)?;
        assert_eq!(
            outbox.pending_end_of_game("observer", "12345")?,
            Some(br#"{"gameId":12345}"#.to_vec())
        );
        assert_eq!(
            outbox.pending_game_timing("observer", "12345")?,
            Some(PendingGameTiming {
                started_at_millis: 1_250,
                ended_at_millis: 5_000,
            })
        );
        outbox.forget_end_of_game("observer", "12345")?;
        outbox.forget_game_timing("observer", "12345")?;
        assert_eq!(outbox.pending_end_of_game("observer", "12345")?, None);
        assert_eq!(outbox.pending_game_timing("observer", "12345")?, None);
        drop(outbox);
        fs::remove_file(path)?;
        Ok(())
    }
}
