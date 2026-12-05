-- rwfbots: persistent player-personality bonds, milestones, and episodic memories.
-- Instants are epoch milliseconds. Milestones are stored as comma-separated keys.

CREATE TABLE rwfbots_player_bonds (
  player_uuid TEXT NOT NULL,
  personality_id TEXT NOT NULL,
  level INTEGER NOT NULL,
  points INTEGER NOT NULL,
  matches_together INTEGER NOT NULL,
  wins_together INTEGER NOT NULL,
  matches_against INTEGER NOT NULL,
  shared_kills INTEGER NOT NULL,
  best_stand_kills INTEGER NOT NULL,
  clutch_saves INTEGER NOT NULL,
  co_objectives INTEGER NOT NULL,
  clutch_wins INTEGER NOT NULL,
  milestones TEXT NOT NULL,
  first_met BIGINT NOT NULL,
  last_seen BIGINT NOT NULL,
  PRIMARY KEY (player_uuid, personality_id)
);

CREATE INDEX idx_rwfbots_player_bonds_player
  ON rwfbots_player_bonds (player_uuid);

CREATE TABLE rwfbots_bond_memories (
  id TEXT PRIMARY KEY NOT NULL,
  player_uuid TEXT NOT NULL,
  personality_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  salience INTEGER NOT NULL,
  map_id TEXT NOT NULL,
  detail_count INTEGER NOT NULL,
  role_tag TEXT NOT NULL,
  recorded_at BIGINT NOT NULL
);

CREATE INDEX idx_rwfbots_bond_memories_pair
  ON rwfbots_bond_memories (player_uuid, personality_id);
