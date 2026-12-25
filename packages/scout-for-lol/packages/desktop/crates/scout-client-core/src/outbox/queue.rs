//! The at-least-once delivery queue and the sequence numbers it hands out.

use rusqlite::{OptionalExtension, TransactionBehavior, params};
use uuid::Uuid;

use super::{ObservationOutbox, OutboxError};
use crate::protocol::ObservationEnvelope;

/// One pending outbox row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingObservation {
    /// Observation idempotency key.
    pub observation_id: Uuid,
    /// Monotonic local sequence.
    pub sequence: u64,
    /// Canonical JSON body.
    pub body: Vec<u8>,
    /// Number of failed delivery attempts.
    pub attempt_count: u32,
}

impl ObservationOutbox {
    /// Return the next durable sequence number.
    ///
    /// # Errors
    ///
    /// Returns a typed SQLite or numeric-range error.
    pub fn next_sequence(&self) -> Result<u64, OutboxError> {
        let mut connection = self.connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        transaction.execute(
            "INSERT OR IGNORE INTO outbox_metadata (singleton, next_sequence)
             SELECT 1, COALESCE(MAX(sequence), 0) + 1 FROM observation_outbox",
            [],
        )?;
        let sequence: i64 = transaction.query_row(
            "UPDATE outbox_metadata SET next_sequence = next_sequence + 1
             WHERE singleton = 1 RETURNING next_sequence - 1",
            [],
            |row| row.get(0),
        )?;
        transaction.commit()?;
        u64::try_from(sequence).map_err(|_| OutboxError::SequenceRange)
    }

    /// Whether this outbox has learned the paired device's backend sequence floor.
    ///
    /// A freshly recreated database must not collect while check-in is
    /// unavailable: allocating from one would collide with observations the
    /// backend retained before the local file disappeared.
    ///
    /// # Errors
    ///
    /// Returns [`OutboxError::Sqlite`] if metadata cannot be read.
    pub fn sequence_is_synchronized(&self) -> Result<bool, OutboxError> {
        let connection = self.connection()?;
        connection
            .query_row(
                "SELECT sequence_synchronized FROM outbox_metadata WHERE singleton = 1",
                [],
                |row| row.get::<_, bool>(0),
            )
            .optional()
            .map(|value| value.unwrap_or(false))
            .map_err(OutboxError::Sqlite)
    }

    /// Raise the local allocator to a backend-confirmed sequence floor.
    ///
    /// Existing pending observations keep their immutable sequence and body;
    /// only newly created observations use the synchronized floor.
    ///
    /// # Errors
    ///
    /// Returns a typed SQLite or numeric-range error.
    pub fn ensure_next_sequence_at_least(&self, floor: u64) -> Result<(), OutboxError> {
        let floor = i64::try_from(floor).map_err(|_| OutboxError::SequenceRange)?;
        let mut connection = self.connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let maximum: Option<i64> =
            transaction.query_row("SELECT MAX(sequence) FROM observation_outbox", [], |row| {
                row.get(0)
            })?;
        let local_floor = maximum.map_or(Ok(1_i64), |sequence| {
            sequence.checked_add(1).ok_or(OutboxError::SequenceRange)
        })?;
        let synchronized_floor = floor.max(local_floor);
        transaction.execute(
            "INSERT OR IGNORE INTO outbox_metadata
               (singleton, next_sequence, sequence_synchronized)
             VALUES (1, ?1, 1)",
            [synchronized_floor],
        )?;
        transaction.execute(
            "UPDATE outbox_metadata
             SET next_sequence = MAX(next_sequence, ?1),
                 sequence_synchronized = 1
             WHERE singleton = 1",
            [synchronized_floor],
        )?;
        transaction.commit()?;
        Ok(())
    }

    /// Insert a validated observation. Identical idempotent retries are harmless.
    ///
    /// # Errors
    ///
    /// Returns a protocol validation, serialization, SQLite, or range error.
    pub fn enqueue(&self, observation: &ObservationEnvelope) -> Result<(), OutboxError> {
        observation.validate()?;
        let body = observation.to_bytes()?;
        let sequence =
            i64::try_from(observation.sequence).map_err(|_| OutboxError::SequenceRange)?;
        let connection = self.connection()?;
        connection.execute(
            "INSERT INTO observation_outbox (observation_id, sequence, body)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(observation_id) DO NOTHING",
            params![observation.observation_id.to_string(), sequence, body],
        )?;
        Ok(())
    }

    /// Replace an older unsent sample for the same bounded resource.
    ///
    /// # Errors
    ///
    /// Returns a validation, serialization, SQLite, or numeric-range error.
    pub fn enqueue_coalesced(
        &self,
        coalesce_key: &str,
        observation: &ObservationEnvelope,
    ) -> Result<(), OutboxError> {
        if coalesce_key.is_empty() || coalesce_key.len() > 128 {
            return Err(OutboxError::InvalidCoalesceKey);
        }
        observation.validate()?;
        let body = observation.to_bytes()?;
        let sequence =
            i64::try_from(observation.sequence).map_err(|_| OutboxError::SequenceRange)?;
        let mut connection = self.connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        transaction.execute(
            "DELETE FROM observation_outbox WHERE coalesce_key = ?1",
            [coalesce_key],
        )?;
        transaction.execute(
            "INSERT INTO observation_outbox
               (observation_id, sequence, body, coalesce_key)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(observation_id) DO NOTHING",
            params![
                observation.observation_id.to_string(),
                sequence,
                body,
                coalesce_key
            ],
        )?;
        transaction.commit()?;
        Ok(())
    }

    /// Read an ordered delivery page.
    ///
    /// # Errors
    ///
    /// Returns a typed SQLite, UUID, or numeric-range error if persisted state
    /// cannot be decoded safely.
    pub fn pending(&self, limit: usize) -> Result<Vec<PendingObservation>, OutboxError> {
        let bounded_limit = limit.clamp(1, 100);
        let limit = i64::try_from(bounded_limit).map_err(|_| OutboxError::SequenceRange)?;
        let connection = self.connection()?;
        let mut statement = connection.prepare(
            "SELECT observation_id, sequence, body, attempt_count
             FROM observation_outbox ORDER BY sequence ASC LIMIT ?1",
        )?;
        let rows = statement.query_map([limit], |row| {
            let id: String = row.get(0)?;
            let sequence: i64 = row.get(1)?;
            let attempt_count: i64 = row.get(3)?;
            Ok((id, sequence, row.get(2)?, attempt_count))
        })?;
        rows.map(|row| {
            let (id, sequence, body, attempt_count) = row?;
            Ok(PendingObservation {
                observation_id: Uuid::parse_str(&id).map_err(OutboxError::Uuid)?,
                sequence: u64::try_from(sequence).map_err(|_| OutboxError::SequenceRange)?,
                body,
                attempt_count: u32::try_from(attempt_count)
                    .map_err(|_| OutboxError::SequenceRange)?,
            })
        })
        .collect()
    }

    /// How many observations are still waiting to be delivered.
    ///
    /// # Errors
    ///
    /// Returns a typed SQLite or numeric-range error.
    pub fn pending_count(&self) -> Result<u64, OutboxError> {
        let count: i64 =
            self.connection()?
                .query_row("SELECT COUNT(*) FROM observation_outbox", [], |row| {
                    row.get(0)
                })?;
        u64::try_from(count).map_err(|_| OutboxError::SequenceRange)
    }

    /// Remove a server-acknowledged observation.
    ///
    /// # Errors
    ///
    /// Returns [`OutboxError::Sqlite`] if the acknowledgement cannot be stored.
    pub fn acknowledge(&self, observation_id: Uuid) -> Result<bool, OutboxError> {
        let connection = self.connection()?;
        let changed = connection.execute(
            "DELETE FROM observation_outbox WHERE observation_id = ?1",
            [observation_id.to_string()],
        )?;
        Ok(changed == 1)
    }

    /// Record a failed delivery attempt without changing ordering or bytes.
    ///
    /// # Errors
    ///
    /// Returns [`OutboxError::Sqlite`] if the failure count cannot be stored.
    pub fn record_failure(&self, observation_id: Uuid) -> Result<bool, OutboxError> {
        let connection = self.connection()?;
        let changed = connection.execute(
            "UPDATE observation_outbox SET attempt_count = attempt_count + 1
             WHERE observation_id = ?1",
            [observation_id.to_string()],
        )?;
        Ok(changed == 1)
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use rusqlite::Connection;
    use serde_json::json;

    use super::super::ObservationOutbox;
    use super::super::tests::temporary_database;
    use crate::protocol::{ObservationEnvelope, ObservationKind};

    #[test]
    fn synchronizes_a_recreated_outbox_with_the_backend_sequence()
    -> Result<(), Box<dyn std::error::Error>> {
        let path = temporary_database();
        let outbox = ObservationOutbox::open(&path)?;

        assert!(!outbox.sequence_is_synchronized()?);
        assert_eq!(outbox.next_sequence()?, 1);
        assert!(!outbox.sequence_is_synchronized()?);
        outbox.ensure_next_sequence_at_least(42)?;
        assert!(outbox.sequence_is_synchronized()?);
        assert_eq!(outbox.next_sequence()?, 42);
        outbox.ensure_next_sequence_at_least(10)?;
        assert_eq!(outbox.next_sequence()?, 43);

        drop(outbox);
        let outbox = ObservationOutbox::open(&path)?;
        assert!(outbox.sequence_is_synchronized()?);
        drop(outbox);
        fs::remove_file(path)?;
        Ok(())
    }

    #[test]
    fn treats_legacy_allocator_metadata_as_already_synchronized()
    -> Result<(), Box<dyn std::error::Error>> {
        let path = temporary_database();
        let connection = Connection::open(&path)?;
        connection.execute_batch(
            "CREATE TABLE outbox_metadata (
               singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
               next_sequence INTEGER NOT NULL
             );
             INSERT INTO outbox_metadata (singleton, next_sequence) VALUES (1, 42);",
        )?;
        drop(connection);

        let outbox = ObservationOutbox::open(&path)?;
        assert!(outbox.sequence_is_synchronized()?);
        assert_eq!(outbox.next_sequence()?, 42);

        drop(outbox);
        fs::remove_file(path)?;
        Ok(())
    }

    #[test]
    fn coalesces_unsent_resource_snapshots_without_dropping_other_observations()
    -> Result<(), Box<dyn std::error::Error>> {
        let path = temporary_database();
        let outbox = ObservationOutbox::open(&path)?;
        let first_frame = ObservationEnvelope::new(
            1,
            ObservationKind::LiveGameFrame,
            "test",
            json!({ "gameTime": 10 }),
        )?;
        let phase = ObservationEnvelope::new(
            2,
            ObservationKind::Gameflow,
            "test",
            json!({ "phase": "InProgress" }),
        )?;
        let latest_frame = ObservationEnvelope::new(
            3,
            ObservationKind::LiveGameFrame,
            "test",
            json!({ "gameTime": 12 }),
        )?;
        let first_lobby_refresh = ObservationEnvelope::new(
            4,
            ObservationKind::Lobby,
            "test",
            json!({ "lobbyId": "lobby-1" }),
        )?;
        let latest_lobby_refresh = ObservationEnvelope::new(
            5,
            ObservationKind::Lobby,
            "test",
            json!({ "lobbyId": "lobby-1" }),
        )?;

        outbox.enqueue_coalesced("live_game_frame", &first_frame)?;
        outbox.enqueue(&phase)?;
        outbox.enqueue_coalesced("live_game_frame", &latest_frame)?;
        outbox.enqueue_coalesced("lobby_refresh", &first_lobby_refresh)?;
        outbox.enqueue_coalesced("lobby_refresh", &latest_lobby_refresh)?;

        let pending = outbox.pending(100)?;
        assert_eq!(pending.len(), 3);
        assert_eq!(pending[0].observation_id, phase.observation_id);
        assert_eq!(pending[1].observation_id, latest_frame.observation_id);
        assert_eq!(
            pending[2].observation_id,
            latest_lobby_refresh.observation_id
        );
        drop(outbox);
        fs::remove_file(path)?;
        Ok(())
    }
}
