-- Events storm-stats refused, kept out of the queue with the reason. Rows return to the
-- outbox at their original position on the next server start.
CREATE TABLE stats_outbox_quarantine (
  seq INTEGER PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL UNIQUE,
  occurred_ms BIGINT NOT NULL,
  event_json TEXT NOT NULL,
  reason TEXT NOT NULL,
  quarantined_ms BIGINT NOT NULL
);
