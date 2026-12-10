-- Staff-asserted legacy (OG) players the archive roster missed. Deliberately kept
-- across /reset: a grant records who the account is, not progress in the game.
CREATE TABLE returning_legacy_grants (
  player_id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  reason TEXT,
  granted_by TEXT NOT NULL,
  granted_at BIGINT NOT NULL
);
