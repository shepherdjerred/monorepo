CREATE TABLE essentials_stats_reset (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  player TEXT NOT NULL,
  at_ms BIGINT NOT NULL,
  source_sequence BIGINT NOT NULL
);
