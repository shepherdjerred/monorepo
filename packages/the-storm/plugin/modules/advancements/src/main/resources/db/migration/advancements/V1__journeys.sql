CREATE TABLE advancements_gate_journeys (
  player_id TEXT PRIMARY KEY NOT NULL,
  journeys INTEGER NOT NULL CHECK (journeys >= 0)
);
