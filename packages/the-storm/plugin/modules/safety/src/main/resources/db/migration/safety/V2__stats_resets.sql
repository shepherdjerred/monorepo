-- A reset must also remove replicated Safety evidence from Storm Stats.
CREATE TABLE safety_stats_reset (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  player TEXT NOT NULL,
  created_at TEXT NOT NULL,
  source_sequence BIGINT NOT NULL
);
