import type { Database } from "bun:sqlite";

export function initializeModerationSchema(db: Database): void {
  db.run(`CREATE TABLE IF NOT EXISTS staff_records (
    event_id TEXT PRIMARY KEY,
    player_uuid TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    payload_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS staff_records_player_time
    ON staff_records(player_uuid, occurred_at DESC);
  CREATE TABLE IF NOT EXISTS staff_safety_resets (
    player_uuid TEXT PRIMARY KEY,
    source_sequence INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS staff_moderation_resets (
    player_uuid TEXT NOT NULL,
    source TEXT NOT NULL,
    source_sequence INTEGER NOT NULL,
    PRIMARY KEY(player_uuid, source)
  );
  CREATE TABLE IF NOT EXISTS staff_mining (
    event_id TEXT PRIMARY KEY,
    player_uuid TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    source_sequence INTEGER NOT NULL,
    world TEXT NOT NULL,
    window_start TEXT NOT NULL,
    diamond_ore INTEGER NOT NULL,
    other_blocks INTEGER NOT NULL,
    active_ms INTEGER NOT NULL,
    placed_ore_excluded INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS staff_mining_player_time ON staff_mining(player_uuid, occurred_at DESC);
  CREATE TABLE IF NOT EXISTS staff_mining_resets (player_uuid TEXT PRIMARY KEY, source_sequence INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS staff_standing (
    player_uuid TEXT PRIMARY KEY,
    source_sequence INTEGER NOT NULL,
    occurred_at TEXT NOT NULL,
    payload_json TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS staff_standing_watermark (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    source_sequence INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS staff_evidence_chunks (
    evidence_id TEXT NOT NULL,
    player_uuid TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    source_sequence INTEGER NOT NULL,
    chunk_index INTEGER NOT NULL,
    chunk_count INTEGER NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY(evidence_id, chunk_index)
  );
  CREATE TABLE IF NOT EXISTS staff_moderation_chunks (
    record_id TEXT NOT NULL,
    player_uuid TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    source_sequence INTEGER NOT NULL,
    source TEXT NOT NULL,
    actor_uuid TEXT,
    actor_name TEXT NOT NULL,
    action TEXT NOT NULL,
    expires_at TEXT,
    chunk_index INTEGER NOT NULL,
    chunk_count INTEGER NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY(record_id, chunk_index)
  );`);
}
