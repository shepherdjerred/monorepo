//! The lobby a game was started from, joined while the client can see both.

use rusqlite::{OptionalExtension, params};

use super::context::validate_game_timing;
use super::{ObservationOutbox, OutboxError};
use crate::protocol::LOBBY_ID_MAX_BYTES;

/// How long a remembered lobby stays eligible to claim a starting game.
///
/// The lobby endpoint answers right up to champion select and disappears as the
/// game begins, so the real gap between the last lobby read and the first
/// `InProgress` read is a tick or two. This bound exists only to stop an
/// abandoned lobby from claiming an unrelated game hours later: a stale key is
/// worse than no key, because it would silently attach one game's roster to
/// another.
const LOBBY_BINDING_WINDOW_MILLIS: i64 = 15 * 60 * 1000;

/// The one recorded outcome of a game's lobby join.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LobbyBinding {
    /// This call recorded the join, to the named lobby.
    Bound(String),
    /// This call recorded that no lobby was witnessed for the game. The client
    /// was not watching when the lobby existed — it started mid-game, or the
    /// game was joined from outside a lobby this device saw.
    Unwitnessed,
    /// An earlier call already recorded this game's outcome.
    AlreadyRecorded,
}

impl ObservationOutbox {
    /// Retain the lobby the local player is in, so a later game can claim it.
    ///
    /// Only the most recent lobby is kept: a player is in one lobby at a time,
    /// and an older one can no longer be the lobby a game starts from.
    ///
    /// # Errors
    ///
    /// Returns a typed validation or SQLite error.
    pub fn remember_observed_lobby(
        &self,
        observer: &str,
        lobby_id: &str,
        observed_at_millis: i64,
    ) -> Result<(), OutboxError> {
        validate_lobby_identity(lobby_id, observed_at_millis)?;
        let connection = self.connection()?;
        connection.execute(
            "INSERT INTO observed_lobby (observer, lobby_id, observed_at_millis)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(observer) DO UPDATE SET
               lobby_id = excluded.lobby_id,
               observed_at_millis = MAX(
                 observed_lobby.observed_at_millis,
                 excluded.observed_at_millis
               )",
            params![observer, lobby_id, observed_at_millis],
        )?;
        Ok(())
    }

    /// Tie a starting game to the lobby that assembled it, at most once.
    ///
    /// LCU exposes `partyId` on the lobby and `gameId` only once the game is in
    /// progress, and nothing links the two: the in-progress session carries no
    /// lobby identity at all. The client is the only party that sees both, so
    /// it records the join here and stamps it onto later observations.
    ///
    /// Exactly one outcome is recorded per game, and the first one wins. A
    /// game's roster cannot change identity partway through, so a later tick
    /// must not be able to move it — and since `InProgress` is read on every
    /// tick for the length of a match, a caller that reacted to the outcome
    /// repeatedly would bury its own log.
    ///
    /// # Errors
    ///
    /// Returns a typed validation or SQLite error.
    pub fn bind_game_to_lobby(
        &self,
        observer: &str,
        game_id: &str,
        observed_at_millis: i64,
    ) -> Result<LobbyBinding, OutboxError> {
        validate_game_timing(game_id, observed_at_millis)?;
        let connection = self.connection()?;
        let already = connection
            .query_row(
                "SELECT 1 FROM game_lobby_binding WHERE observer = ?1 AND game_id = ?2",
                [observer, game_id],
                |_| Ok(()),
            )
            .optional()?
            .is_some();
        if already {
            return Ok(LobbyBinding::AlreadyRecorded);
        }
        let lobby_id = connection
            .query_row(
                "SELECT lobby_id FROM observed_lobby
                 WHERE observer = ?1
                   AND observed_at_millis >= ?2
                   AND observed_at_millis <= ?3",
                params![
                    observer,
                    observed_at_millis.saturating_sub(LOBBY_BINDING_WINDOW_MILLIS),
                    observed_at_millis
                ],
                |row| row.get::<_, String>(0),
            )
            .optional()?;
        connection.execute(
            "INSERT INTO game_lobby_binding (observer, game_id, lobby_id)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(observer, game_id) DO NOTHING",
            params![observer, game_id, lobby_id],
        )?;
        Ok(match lobby_id {
            Some(lobby_id) => LobbyBinding::Bound(lobby_id),
            None => LobbyBinding::Unwitnessed,
        })
    }

    /// The lobby this game was started from, when the client witnessed both.
    ///
    /// # Errors
    ///
    /// Returns [`OutboxError::Sqlite`] if local state cannot be read.
    pub fn lobby_for_game(
        &self,
        observer: &str,
        game_id: &str,
    ) -> Result<Option<String>, OutboxError> {
        let connection = self.connection()?;
        connection
            .query_row(
                "SELECT lobby_id FROM game_lobby_binding
                 WHERE observer = ?1 AND game_id = ?2 AND lobby_id IS NOT NULL",
                [observer, game_id],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(OutboxError::Sqlite)
    }
}

fn validate_lobby_identity(lobby_id: &str, observed_at_millis: i64) -> Result<(), OutboxError> {
    if lobby_id.is_empty() || lobby_id.len() > LOBBY_ID_MAX_BYTES {
        return Err(OutboxError::InvalidLobbyId);
    }
    if observed_at_millis <= 0 {
        return Err(OutboxError::InvalidGameTimestamp);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::super::ObservationOutbox;
    use super::super::tests::temporary_database;
    use super::{LOBBY_BINDING_WINDOW_MILLIS, LobbyBinding};

    /// A fixed, positive clock. The binding window is relative, so these tests
    /// only need two instants a known distance apart.
    const NOW: i64 = 1_700_000_000_000;

    #[test]
    fn a_game_claims_the_lobby_that_assembled_it() -> Result<(), Box<dyn std::error::Error>> {
        let path = temporary_database();
        let outbox = ObservationOutbox::open(&path)?;
        outbox.remember_observed_lobby("observer", "party-1", NOW)?;

        assert_eq!(
            outbox.bind_game_to_lobby("observer", "game-1", NOW + 90_000)?,
            LobbyBinding::Bound("party-1".to_owned()),
        );
        assert_eq!(
            outbox.lobby_for_game("observer", "game-1")?,
            Some("party-1".to_owned()),
            "the join has to survive for the observations that follow it",
        );

        let _ = fs::remove_file(&path);
        Ok(())
    }

    #[test]
    fn a_games_lobby_is_recorded_once_and_cannot_be_moved() -> Result<(), Box<dyn std::error::Error>>
    {
        let path = temporary_database();
        let outbox = ObservationOutbox::open(&path)?;
        outbox.remember_observed_lobby("observer", "party-1", NOW)?;
        outbox.bind_game_to_lobby("observer", "game-1", NOW)?;

        // A new lobby appearing mid-match must not retarget a started game.
        outbox.remember_observed_lobby("observer", "party-2", NOW + 60_000)?;
        assert_eq!(
            outbox.bind_game_to_lobby("observer", "game-1", NOW + 60_000)?,
            LobbyBinding::AlreadyRecorded,
        );
        assert_eq!(
            outbox.lobby_for_game("observer", "game-1")?,
            Some("party-1".to_owned())
        );

        let _ = fs::remove_file(&path);
        Ok(())
    }

    #[test]
    fn a_game_no_lobby_was_seen_for_records_that_it_has_none()
    -> Result<(), Box<dyn std::error::Error>> {
        let path = temporary_database();
        let outbox = ObservationOutbox::open(&path)?;

        assert_eq!(
            outbox.bind_game_to_lobby("observer", "game-1", NOW)?,
            LobbyBinding::Unwitnessed,
            "a client started mid-game never saw the lobby",
        );
        assert_eq!(outbox.lobby_for_game("observer", "game-1")?, None);
        assert_eq!(
            outbox.bind_game_to_lobby("observer", "game-1", NOW + 3_000)?,
            LobbyBinding::AlreadyRecorded,
            "the absence is recorded too, so the caller reports it once",
        );

        let _ = fs::remove_file(&path);
        Ok(())
    }

    #[test]
    fn an_abandoned_lobby_cannot_claim_a_much_later_game() -> Result<(), Box<dyn std::error::Error>>
    {
        let path = temporary_database();
        let outbox = ObservationOutbox::open(&path)?;
        outbox.remember_observed_lobby("observer", "party-1", NOW)?;

        assert_eq!(
            outbox.bind_game_to_lobby(
                "observer",
                "game-1",
                NOW + LOBBY_BINDING_WINDOW_MILLIS + 1
            )?,
            LobbyBinding::Unwitnessed,
            "a stale key would attach one game's roster to another",
        );

        let _ = fs::remove_file(&path);
        Ok(())
    }

    #[test]
    fn only_the_current_lobby_is_remembered() -> Result<(), Box<dyn std::error::Error>> {
        let path = temporary_database();
        let outbox = ObservationOutbox::open(&path)?;
        outbox.remember_observed_lobby("observer", "party-1", NOW)?;
        outbox.remember_observed_lobby("observer", "party-2", NOW + 60_000)?;

        assert_eq!(
            outbox.bind_game_to_lobby("observer", "game-1", NOW + 120_000)?,
            LobbyBinding::Bound("party-2".to_owned()),
            "a player is in one lobby at a time, and it is the latest one",
        );

        let _ = fs::remove_file(&path);
        Ok(())
    }

    #[test]
    fn a_lobby_identity_outside_the_protocol_bound_is_refused()
    -> Result<(), Box<dyn std::error::Error>> {
        let path = temporary_database();
        let outbox = ObservationOutbox::open(&path)?;

        assert!(outbox.remember_observed_lobby("observer", "", NOW).is_err());
        assert!(
            outbox
                .remember_observed_lobby("observer", &"p".repeat(129), NOW)
                .is_err(),
            "the envelope would reject it later; fail at the boundary instead",
        );

        let _ = fs::remove_file(&path);
        Ok(())
    }
}
