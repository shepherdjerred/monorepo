-- Cumulative spell cast counts and per-player gameplay milestones from live signals.

CREATE TABLE stats_spell_counts (
  player_uuid TEXT NOT NULL,
  spell_id TEXT NOT NULL,
  casts INTEGER NOT NULL,
  PRIMARY KEY (player_uuid, spell_id)
);

CREATE TABLE stats_player_milestones (
  player_uuid TEXT PRIMARY KEY NOT NULL,
  highest_mob_level INTEGER NOT NULL DEFAULT 0,
  highest_storm_tier INTEGER NOT NULL DEFAULT 0,
  arena_runs INTEGER NOT NULL DEFAULT 0,
  arena_victories INTEGER NOT NULL DEFAULT 0
);
