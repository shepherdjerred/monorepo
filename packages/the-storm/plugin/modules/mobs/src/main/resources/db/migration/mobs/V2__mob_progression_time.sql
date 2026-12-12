CREATE TABLE mobs_progression_time (
  player TEXT PRIMARY KEY NOT NULL,
  active_ms INTEGER NOT NULL CHECK (active_ms >= 0)
);

CREATE TABLE mobs_progression_import (
  id INTEGER PRIMARY KEY CHECK (id = 1)
);
