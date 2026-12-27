-- Per-player Simple Voice Chat audience preference and one-time ground-rules notice state.
CREATE TABLE voice_player_preference (
  player TEXT PRIMARY KEY NOT NULL,
  audience TEXT NOT NULL CHECK (audience IN ('everyone', 'town_and_friends', 'friends', 'off')),
  notice_seen INTEGER NOT NULL DEFAULT 0 CHECK (notice_seen IN (0, 1))
);
