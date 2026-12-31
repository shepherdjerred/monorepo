-- Anonymous gameplay totals waiting to be sent to storm-stats. No player or position is stored.
CREATE TABLE stats_counter_pending (
  bucket_ms BIGINT NOT NULL,
  counter TEXT NOT NULL,
  subkey TEXT NOT NULL,
  world TEXT NOT NULL,
  amount BIGINT NOT NULL,
  PRIMARY KEY (bucket_ms, counter, subkey, world)
);

-- When each counter began, so a missing count can be told apart from an untracked one.
CREATE TABLE stats_counter_tracking (
  counter TEXT PRIMARY KEY NOT NULL,
  since_ms BIGINT NOT NULL
);

-- Subkeys each counter has used. The per-counter limit applies to this list, across restarts.
CREATE TABLE stats_counter_subkey (
  counter TEXT NOT NULL,
  subkey TEXT NOT NULL,
  PRIMARY KEY (counter, subkey)
);
