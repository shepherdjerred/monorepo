-- The export cursor must not be reused after a player reset.
CREATE TABLE arena_duel_history (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id TEXT NOT NULL UNIQUE,
  ended_at BIGINT NOT NULL,
  public_match INTEGER NOT NULL CHECK (public_match IN (0, 1)),
  summary TEXT NOT NULL,
  timeline TEXT NOT NULL
);
CREATE TABLE arena_duel_roster (
  match_id TEXT NOT NULL REFERENCES arena_duel_history(match_id) ON DELETE CASCADE,
  player TEXT NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (match_id, player)
);
CREATE INDEX arena_duel_player ON arena_duel_roster(player);
CREATE INDEX arena_duel_name ON arena_duel_roster(name COLLATE NOCASE);
