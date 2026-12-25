//! Replay receipts: what the server said about each local replay file, and
//! when the file may be offered again.
//!
//! One clock decides when: the caller's. Every method that stores or compares
//! a rejection or deferral time takes `now_millis`, so a receipt lapses exactly
//! its interval after the time it was recorded with. `uploaded_at` and
//! `handled_at` are records only; nothing compares them.

use rusqlite::{TransactionBehavior, named_params, params};

use super::{ObservationOutbox, OutboxError};

/// How long a replay rejection the server can revisit stands before the
/// client asks about the file again.
///
/// The backend reopens rejections when the rule that produced them was wrong
/// (a validator that did not understand a new patch's chunks, a remake it
/// refused), and it can come to vouch for a match it could not vouch for
/// earlier. A rejection held forever on the device never learns about either,
/// so these are re-asked once a day. The re-ask is an offer — a digest and a
/// size, no file bytes — and the file is uploaded only if the server answers
/// "want"; a repeat refusal restarts the interval.
///
/// One day keeps the cost to a single small request per refused file per day,
/// while a backend fix reaches every device within a day of deploying.
pub const REPLAY_REJECTION_RECHECK_MILLIS: i64 = 24 * 60 * 60 * 1000;

/// A `rejected_replay` row that still stands at `:now_millis`, given
/// `:recheck_millis` = [`REPLAY_REJECTION_RECHECK_MILLIS`].
///
/// Upload refusals (400, 403) and "never" offers (kept as 409) are the server's
/// judgment of the match and can change, so they lapse after the re-check
/// interval. A file too large (413) or not a replay at all (415) cannot become
/// acceptable, so those stand forever.
const STANDING_REJECTION_SQL: &str = "(status_code NOT IN (400, 403, 409)
   OR CAST(ROUND(unixepoch(rejected_at, 'subsec') * 1000) AS INTEGER)
      + :recheck_millis > :now_millis)";

/// `:now_millis` as the UTC text `rejected_at` and `last_deferred_at` hold.
///
/// This is SQLite's `CURRENT_TIMESTAMP` format with milliseconds added.
/// `unixepoch(…, 'subsec')` reads both, so rows an older build stored in whole
/// seconds keep their time without a migration, and an older build that opens
/// this database reads the new rows to the second.
const NOW_TEXT_SQL: &str = "strftime('%Y-%m-%d %H:%M:%f', :now_millis / 1000.0, 'unixepoch')";

impl ObservationOutbox {
    /// Return whether a content-addressed replay has a durable server receipt.
    ///
    /// # Errors
    ///
    /// Returns [`OutboxError::Sqlite`] if local receipt state cannot be read.
    pub fn replay_uploaded(&self, digest: &str) -> Result<bool, OutboxError> {
        let connection = self.connection()?;
        let count: i64 = connection.query_row(
            "SELECT COUNT(*) FROM uploaded_replay WHERE digest = ?1",
            [digest],
            |row| row.get(0),
        )?;
        Ok(count == 1)
    }

    /// Return whether a replay is stored, or refused by a rejection that still
    /// stands at `now_millis`.
    ///
    /// A revisitable rejection older than [`REPLAY_REJECTION_RECHECK_MILLIS`]
    /// no longer counts, so the scan offers the file again.
    ///
    /// # Errors
    ///
    /// Returns [`OutboxError::Sqlite`] if local receipt state cannot be read.
    pub fn replay_handled(&self, digest: &str, now_millis: i64) -> Result<bool, OutboxError> {
        let connection = self.connection()?;
        let handled: bool = connection.query_row(
            &format!(
                "SELECT EXISTS (SELECT 1 FROM uploaded_replay WHERE digest = :digest)
                   OR EXISTS (SELECT 1 FROM rejected_replay
                              WHERE digest = :digest AND {STANDING_REJECTION_SQL})"
            ),
            named_params! {
                ":digest": digest,
                ":now_millis": now_millis,
                ":recheck_millis": REPLAY_REJECTION_RECHECK_MILLIS,
            },
            |row| row.get(0),
        )?;
        Ok(handled)
    }

    /// Return whether this unchanged file is already settled at `now_millis`:
    /// its digest is stored or refused by a rejection that still stands.
    ///
    /// The file identity only saves re-hashing; it never outlives the receipt
    /// it points at, so a lapsed rejection is offered again like any other.
    ///
    /// # Errors
    ///
    /// Returns [`OutboxError::Sqlite`] if local file identity state cannot be read.
    pub fn replay_file_handled(
        &self,
        path: &str,
        bytes: i64,
        modified_at_millis: i64,
        now_millis: i64,
    ) -> Result<bool, OutboxError> {
        let connection = self.connection()?;
        let handled: bool = connection.query_row(
            &format!(
                "SELECT EXISTS (
                   SELECT 1 FROM handled_replay_file AS file
                   WHERE path = :path AND bytes = :bytes
                     AND modified_at_millis = :modified_at_millis
                     AND (EXISTS (SELECT 1 FROM uploaded_replay WHERE digest = file.digest)
                          OR EXISTS (SELECT 1 FROM rejected_replay
                                     WHERE digest = file.digest AND {STANDING_REJECTION_SQL})))"
            ),
            named_params! {
                ":path": path,
                ":bytes": bytes,
                ":modified_at_millis": modified_at_millis,
                ":now_millis": now_millis,
                ":recheck_millis": REPLAY_REJECTION_RECHECK_MILLIS,
            },
            |row| row.get(0),
        )?;
        Ok(handled)
    }

    /// Associate an unchanged local replay with its durable terminal receipt.
    ///
    /// # Errors
    ///
    /// Returns [`OutboxError::Sqlite`] if local file identity state cannot be written.
    pub fn mark_replay_file_handled(
        &self,
        path: &str,
        bytes: i64,
        modified_at_millis: i64,
        digest: &str,
    ) -> Result<(), OutboxError> {
        let connection = self.connection()?;
        connection.execute(
            "INSERT INTO handled_replay_file (path, bytes, modified_at_millis, digest)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(path) DO UPDATE SET
               bytes = excluded.bytes,
               modified_at_millis = excluded.modified_at_millis,
               digest = excluded.digest,
               handled_at = CURRENT_TIMESTAMP",
            params![path, bytes, modified_at_millis, digest],
        )?;
        Ok(())
    }

    /// Persist a successful content-addressed replay receipt.
    ///
    /// A replay stored after a re-check supersedes the rejection that preceded
    /// it, so the inventory reports one state per file.
    ///
    /// # Errors
    ///
    /// Returns [`OutboxError::Sqlite`] if the receipt cannot be persisted.
    pub fn mark_replay_uploaded(&self, digest: &str, game_id: &str) -> Result<(), OutboxError> {
        let mut connection = self.connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        transaction.execute(
            "INSERT INTO uploaded_replay (digest, game_id) VALUES (?1, ?2)
             ON CONFLICT(digest) DO NOTHING",
            params![digest, game_id],
        )?;
        transaction.execute("DELETE FROM rejected_replay WHERE digest = ?1", [digest])?;
        transaction.commit()?;
        Ok(())
    }

    /// Persist a file-specific rejection so later replays can proceed.
    ///
    /// A repeat rejection restarts the re-check interval: `rejected_at` is the
    /// server's latest answer, not its first. `now_millis` is the time of that
    /// answer; a time read before a long upload would lapse early.
    ///
    /// # Errors
    ///
    /// Returns [`OutboxError::Sqlite`] if the rejection cannot be persisted.
    pub fn mark_replay_rejected(
        &self,
        digest: &str,
        game_id: &str,
        status_code: u16,
        now_millis: i64,
    ) -> Result<(), OutboxError> {
        let connection = self.connection()?;
        connection.execute(
            &format!(
                "INSERT INTO rejected_replay (digest, game_id, status_code, rejected_at)
                 VALUES (:digest, :game_id, :status_code, {NOW_TEXT_SQL})
                 ON CONFLICT(digest) DO UPDATE SET
                   game_id = excluded.game_id,
                   status_code = excluded.status_code,
                   rejected_at = excluded.rejected_at"
            ),
            named_params! {
                ":digest": digest,
                ":game_id": game_id,
                ":status_code": status_code,
                ":now_millis": now_millis,
            },
        )?;
        Ok(())
    }

    /// Count one deferral of a replay and return how many it has now had.
    ///
    /// A deferral is the backend saying "not yet", so the file stays unhandled
    /// and is offered again next scan. Without a tally that loop is invisible:
    /// a replay the backend will never accept looks exactly like one that is
    /// about to succeed.
    ///
    /// A deferral of a re-checked file replaces its lapsed rejection: the
    /// server no longer refuses it, it only cannot take it yet.
    ///
    /// The backoff in [`Self::replay_retry_due`] counts from `now_millis`.
    ///
    /// # Errors
    ///
    /// Returns [`OutboxError::Sqlite`] if the tally cannot be persisted.
    pub fn record_replay_deferral(
        &self,
        digest: &str,
        game_id: &str,
        now_millis: i64,
    ) -> Result<i64, OutboxError> {
        let mut connection = self.connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        transaction.execute(
            &format!(
                "INSERT INTO deferred_replay
                   (digest, game_id, attempts, first_deferred_at, last_deferred_at)
                 VALUES (:digest, :game_id, 1, {NOW_TEXT_SQL}, {NOW_TEXT_SQL})
                 ON CONFLICT(digest) DO UPDATE SET
                   attempts = attempts + 1,
                   last_deferred_at = excluded.last_deferred_at"
            ),
            named_params! {
                ":digest": digest,
                ":game_id": game_id,
                ":now_millis": now_millis,
            },
        )?;
        transaction.execute("DELETE FROM rejected_replay WHERE digest = ?1", [digest])?;
        let attempts = transaction.query_row(
            "SELECT attempts FROM deferred_replay WHERE digest = ?1",
            [digest],
            |row| row.get(0),
        )?;
        transaction.commit()?;
        Ok(attempts)
    }

    /// Retry temporary missing-evidence responses with a durable, capped delay.
    ///
    /// # Errors
    /// Returns a SQLite error when the replay schedule cannot be read.
    pub fn replay_retry_due(&self, digest: &str, now_millis: i64) -> Result<bool, OutboxError> {
        self.connection()?.query_row(
            "SELECT COALESCE((SELECT CAST(ROUND(unixepoch(last_deferred_at, 'subsec') * 1000) AS INTEGER) + MIN(3600000, 30000 * attempts) <= ?2 FROM deferred_replay WHERE digest = ?1), 1)",
            params![digest, now_millis], |row| row.get(0),
        ).map_err(OutboxError::Sqlite)
    }

    /// How many times this replay has been deferred so far.
    ///
    /// # Errors
    ///
    /// Returns [`OutboxError::Sqlite`] if the tally cannot be read.
    pub fn replay_deferrals(&self, digest: &str) -> Result<i64, OutboxError> {
        let connection = self.connection()?;
        let attempts = connection.query_row(
            "SELECT COALESCE((SELECT attempts FROM deferred_replay WHERE digest = ?1), 0)",
            [digest],
            |row| row.get(0),
        )?;
        Ok(attempts)
    }

    /// Every replay this device has reached a conclusion about.
    ///
    /// The server cannot see a machine's disk, so without this it has no idea a
    /// replay exists until the device happens to offer it. Reporting the
    /// inventory lets it come back for one later, once a match it could not
    /// vouch for earlier becomes known.
    ///
    /// # Errors
    ///
    /// Returns [`OutboxError::Sqlite`] if the inventory cannot be read.
    pub fn replay_inventory(&self, limit: u32) -> Result<Vec<ReplayInventoryRow>, OutboxError> {
        let connection = self.connection()?;
        let mut statement = connection.prepare(
            "SELECT digest, game_id, 'uploaded' AS state FROM uploaded_replay
             UNION ALL
             SELECT digest, game_id, 'rejected' AS state FROM rejected_replay
             WHERE digest NOT IN (SELECT digest FROM uploaded_replay)
             UNION ALL
             SELECT digest, game_id, 'deferred' AS state FROM deferred_replay
             WHERE digest NOT IN (SELECT digest FROM uploaded_replay)
               AND digest NOT IN (SELECT digest FROM rejected_replay)
             LIMIT ?1",
        )?;
        let rows = statement.query_map([limit], |row| {
            Ok(ReplayInventoryRow {
                digest: row.get(0)?,
                game_id: row.get(1)?,
                state: row.get(2)?,
            })
        })?;
        let mut inventory = Vec::new();
        for row in rows {
            inventory.push(row?);
        }
        Ok(inventory)
    }
}

/// One replay this device holds, and what became of it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReplayInventoryRow {
    /// Content address of the file.
    pub digest: String,
    /// Game the replay claims to be.
    pub game_id: String,
    /// `uploaded`, `rejected`, or `deferred`.
    pub state: String,
}

#[cfg(test)]
mod tests;
