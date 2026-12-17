-- Staff warnings join the moderation audit log, and each one waits in
-- essentials_warning_deliveries until its player has seen it.
--
-- SQLite cannot widen a CHECK, so the log is rebuilt. Ids carry over, and so does
-- the AUTOINCREMENT high-water mark: the stats export reads the log by id cursor
-- and resets record it, so an id must never be reused.
CREATE TABLE essentials_moderation_log_v12 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('kick', 'ban', 'unban', 'warn')),
  actor TEXT,
  actor_name TEXT NOT NULL,
  reason TEXT NOT NULL,
  at BIGINT NOT NULL,
  expires_at BIGINT
);

INSERT INTO essentials_moderation_log_v12
  (id, target, action, actor, actor_name, reason, at, expires_at)
SELECT id, target, action, actor, actor_name, reason, at, expires_at
FROM essentials_moderation_log;

DELETE FROM sqlite_sequence WHERE name = 'essentials_moderation_log_v12';
INSERT INTO sqlite_sequence (name, seq)
SELECT 'essentials_moderation_log_v12', seq
FROM sqlite_sequence WHERE name = 'essentials_moderation_log';

DROP TABLE essentials_moderation_log;

ALTER TABLE essentials_moderation_log_v12 RENAME TO essentials_moderation_log;

CREATE INDEX essentials_moderation_log_target ON essentials_moderation_log (target, id);

-- One row per warning. delivered_at is NULL until the player has been shown it.
CREATE TABLE essentials_warning_deliveries (
  log_id INTEGER PRIMARY KEY NOT NULL
    REFERENCES essentials_moderation_log (id) ON DELETE CASCADE,
  target TEXT NOT NULL,
  delivered_at BIGINT
);

CREATE INDEX essentials_warning_deliveries_target
ON essentials_warning_deliveries (target, delivered_at);
