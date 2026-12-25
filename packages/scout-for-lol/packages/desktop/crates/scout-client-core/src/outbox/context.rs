//! Observer-scoped transient game context. Legacy rows are retained without joining them.

use super::{ObservationOutbox, OutboxError, has_column};
use crate::protocol::MAX_OBSERVATION_BYTES;
use rusqlite::{Connection, OptionalExtension, params};

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS pending_end_of_game (
 observer TEXT NOT NULL, game_id TEXT NOT NULL, body BLOB NOT NULL,
 captured_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(observer, game_id));
CREATE TABLE IF NOT EXISTS pending_game_timing (
 observer TEXT NOT NULL, game_id TEXT NOT NULL, started_at_millis INTEGER, ended_at_millis INTEGER,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(observer, game_id));
CREATE TABLE IF NOT EXISTS observed_lobby (
 observer TEXT PRIMARY KEY, lobby_id TEXT NOT NULL, observed_at_millis INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS game_lobby_binding (
 observer TEXT NOT NULL, game_id TEXT NOT NULL, lobby_id TEXT,
 bound_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(observer, game_id));";

pub(super) fn migrate(connection: &mut Connection) -> Result<(), OutboxError> {
    let transaction = connection.transaction()?;
    for table in [
        "pending_end_of_game",
        "pending_game_timing",
        "observed_lobby",
        "game_lobby_binding",
    ] {
        let exists: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
            params![table],
            |row| row.get(0),
        )?;
        if exists && !has_column(&transaction, table, "observer")? {
            transaction.execute_batch(&format!(
                "ALTER TABLE {table} RENAME TO {table}_unqualified_v1;"
            ))?;
        }
    }
    transaction.execute_batch(SCHEMA)?;
    transaction.commit()?;
    Ok(())
}

/// Durable local timing evidence for a game observed from start through EOG.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingGameTiming {
    /// Playable-game start derived from the live client clock.
    pub started_at_millis: i64,
    /// First local observation of the end-of-game transition.
    pub ended_at_millis: i64,
}

impl ObservationOutbox {
    /// Retain transient end-game evidence until match history can complete it.
    ///
    /// # Errors
    ///
    /// Returns a typed validation or SQLite error.
    pub fn remember_end_of_game(
        &self,
        observer: &str,
        game_id: &str,
        body: &[u8],
    ) -> Result<(), OutboxError> {
        if game_id.is_empty() || game_id.len() > 32 {
            return Err(OutboxError::InvalidGameId);
        }
        if body.len() > MAX_OBSERVATION_BYTES {
            return Err(OutboxError::FragmentTooLarge(body.len()));
        }
        let connection = self.connection()?;
        connection.execute(
            "INSERT INTO pending_end_of_game (observer, game_id, body) VALUES (?1, ?2, ?3)
             ON CONFLICT(observer, game_id) DO UPDATE SET
               body = excluded.body,
               captured_at = CURRENT_TIMESTAMP",
            params![observer, game_id, body],
        )?;
        Ok(())
    }

    /// Read retained end-game evidence for one Riot game id.
    ///
    /// # Errors
    ///
    /// Returns [`OutboxError::Sqlite`] if local state cannot be read.
    pub fn pending_end_of_game(
        &self,
        observer: &str,
        game_id: &str,
    ) -> Result<Option<Vec<u8>>, OutboxError> {
        let connection = self.connection()?;
        connection
            .query_row(
                "SELECT body FROM pending_end_of_game WHERE observer = ?1 AND game_id = ?2",
                [observer, game_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(OutboxError::Sqlite)
    }

    /// Remove an end-game fragment after its complete bundle is durable.
    ///
    /// # Errors
    ///
    /// Returns [`OutboxError::Sqlite`] if local state cannot be changed.
    pub fn forget_end_of_game(&self, observer: &str, game_id: &str) -> Result<(), OutboxError> {
        let connection = self.connection()?;
        connection.execute(
            "DELETE FROM pending_end_of_game WHERE observer = ?1 AND game_id = ?2",
            [observer, game_id],
        )?;
        Ok(())
    }

    /// Retain the latest live-clock estimate until EOG freezes the timing pair.
    ///
    /// # Errors
    ///
    /// Returns a typed validation or SQLite error.
    pub fn remember_game_start(
        &self,
        observer: &str,
        game_id: &str,
        started_at_millis: i64,
    ) -> Result<(), OutboxError> {
        validate_game_timing(game_id, started_at_millis)?;
        let connection = self.connection()?;
        connection.execute(
            "INSERT INTO pending_game_timing (observer, game_id, started_at_millis)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(observer, game_id) DO UPDATE SET
               started_at_millis = CASE
                 WHEN pending_game_timing.started_at_millis IS NULL
                   THEN excluded.started_at_millis
                 WHEN pending_game_timing.ended_at_millis IS NULL
                   THEN excluded.started_at_millis
                 ELSE pending_game_timing.started_at_millis
               END,
               updated_at = CURRENT_TIMESTAMP",
            params![observer, game_id, started_at_millis],
        )?;
        Ok(())
    }

    /// Retain the earliest observation of a game's end-of-game transition.
    ///
    /// # Errors
    ///
    /// Returns a typed validation or SQLite error.
    pub fn remember_game_end(
        &self,
        observer: &str,
        game_id: &str,
        ended_at_millis: i64,
    ) -> Result<(), OutboxError> {
        validate_game_timing(game_id, ended_at_millis)?;
        let connection = self.connection()?;
        connection.execute(
            "INSERT INTO pending_game_timing (observer, game_id, ended_at_millis)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(observer, game_id) DO UPDATE SET
               ended_at_millis = CASE
                 WHEN pending_game_timing.ended_at_millis IS NULL
                   THEN excluded.ended_at_millis
                 ELSE MIN(pending_game_timing.ended_at_millis, excluded.ended_at_millis)
               END,
               updated_at = CURRENT_TIMESTAMP",
            params![observer, game_id, ended_at_millis],
        )?;
        Ok(())
    }

    /// Read timing only after both the playable start and EOG were observed.
    ///
    /// # Errors
    ///
    /// Returns [`OutboxError::Sqlite`] if local state cannot be read.
    pub fn pending_game_timing(
        &self,
        observer: &str,
        game_id: &str,
    ) -> Result<Option<PendingGameTiming>, OutboxError> {
        let connection = self.connection()?;
        connection
            .query_row(
                "SELECT started_at_millis, ended_at_millis
                 FROM pending_game_timing
                 WHERE observer = ?1 AND game_id = ?2
                   AND started_at_millis IS NOT NULL
                   AND ended_at_millis IS NOT NULL",
                [observer, game_id],
                |row| {
                    Ok(PendingGameTiming {
                        started_at_millis: row.get(0)?,
                        ended_at_millis: row.get(1)?,
                    })
                },
            )
            .optional()
            .map_err(OutboxError::Sqlite)
    }

    /// Remove timing evidence after its complete post-game bundle is durable.
    ///
    /// # Errors
    ///
    /// Returns [`OutboxError::Sqlite`] if local state cannot be changed.
    pub fn forget_game_timing(&self, observer: &str, game_id: &str) -> Result<(), OutboxError> {
        let connection = self.connection()?;
        connection.execute(
            "DELETE FROM pending_game_timing WHERE observer = ?1 AND game_id = ?2",
            [observer, game_id],
        )?;
        Ok(())
    }
}

pub(super) fn validate_game_timing(
    game_id: &str,
    timestamp_millis: i64,
) -> Result<(), OutboxError> {
    if game_id.is_empty() || game_id.len() > 32 {
        return Err(OutboxError::InvalidGameId);
    }
    if timestamp_millis <= 0 {
        return Err(OutboxError::InvalidGameTimestamp);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::{LobbyBinding, ObservationOutbox};
    use rusqlite::Connection;

    #[test]
    fn fragments_and_lobbies_cannot_cross_accounts() -> Result<(), Box<dyn std::error::Error>> {
        let path =
            std::env::temp_dir().join(format!("scout-context-{}.sqlite", uuid::Uuid::new_v4()));
        let outbox = ObservationOutbox::open(&path)?;
        outbox.remember_end_of_game("one", "123", b"first")?;
        outbox.remember_game_start("one", "123", 1000)?;
        outbox.remember_game_end("one", "123", 2000)?;
        outbox.remember_observed_lobby("one", "party-one", 1000)?;
        assert_eq!(outbox.pending_end_of_game("two", "123")?, None);
        assert_eq!(outbox.pending_game_timing("two", "123")?, None);
        assert_eq!(
            outbox.bind_game_to_lobby("two", "123", 1000)?,
            LobbyBinding::Unwitnessed
        );
        assert_eq!(
            outbox.bind_game_to_lobby("one", "123", 1000)?,
            LobbyBinding::Bound("party-one".to_owned())
        );
        outbox.remember_end_of_game("two", "123", b"second")?;
        let reopened = ObservationOutbox::open(&path)?;
        assert_eq!(
            reopened.pending_end_of_game("one", "123")?,
            Some(b"first".to_vec())
        );
        assert_eq!(
            reopened.pending_end_of_game("two", "123")?,
            Some(b"second".to_vec())
        );
        std::fs::remove_file(path)?;
        Ok(())
    }

    #[test]
    fn unqualified_legacy_fragments_survive_without_becoming_owned_evidence()
    -> Result<(), Box<dyn std::error::Error>> {
        let path = std::env::temp_dir().join(format!(
            "scout-context-migration-{}.sqlite",
            uuid::Uuid::new_v4()
        ));
        let connection = Connection::open(&path)?;
        connection.execute_batch("CREATE TABLE pending_end_of_game (game_id TEXT PRIMARY KEY, body BLOB NOT NULL); INSERT INTO pending_end_of_game VALUES ('123', X'7B7D');")?;
        let outbox = ObservationOutbox::open(&path)?;
        assert_eq!(outbox.pending_end_of_game("one", "123")?, None);
        assert_eq!(
            connection.query_row(
                "SELECT body FROM pending_end_of_game_unqualified_v1 WHERE game_id = '123'",
                [],
                |row| row.get::<_, Vec<u8>>(0)
            )?,
            b"{}".to_vec()
        );
        let reopened = ObservationOutbox::open(&path)?;
        assert_eq!(reopened.pending_end_of_game("one", "123")?, None);
        // Windows refuses to delete a file that is still open.
        drop(connection);
        std::fs::remove_file(path)?;
        Ok(())
    }
}
