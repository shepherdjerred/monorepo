CREATE TABLE chat_mute_audit (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  player TEXT NOT NULL,
  action TEXT NOT NULL,
  issuer TEXT NOT NULL,
  reason TEXT NOT NULL,
  at_ms BIGINT NOT NULL,
  until_ms BIGINT NOT NULL
);
CREATE TABLE chat_stats_reset (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  player TEXT NOT NULL,
  at_ms BIGINT NOT NULL,
  source_sequence BIGINT NOT NULL
);
