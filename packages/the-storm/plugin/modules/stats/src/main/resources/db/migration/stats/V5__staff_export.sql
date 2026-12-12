-- Checkpoints advance atomically with staff evidence being added to the outbox.
CREATE TABLE stats_staff_export_cursor (
  source TEXT PRIMARY KEY NOT NULL,
  last_id BIGINT NOT NULL
);

CREATE TABLE stats_mining_sample (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  player_uuid TEXT NOT NULL,
  player_name TEXT NOT NULL,
  world TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  diamond_ore INTEGER NOT NULL,
  other_blocks INTEGER NOT NULL,
  active_ms BIGINT NOT NULL,
  placed_ore_excluded INTEGER NOT NULL
);
CREATE TABLE stats_mining_reset (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  player TEXT NOT NULL,
  at_ms BIGINT NOT NULL,
  source_sequence BIGINT NOT NULL
);
