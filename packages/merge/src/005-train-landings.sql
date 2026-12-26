-- What a landing has asked GitHub to merge, keyed by the revision of its land
-- claim. "dispatched" maps a batch ID to GitHub's request ID, or to null from
-- just before the request until GitHub returns that ID. A missing row means the
-- landing kept no record, so nothing about it can be proven.
CREATE TABLE IF NOT EXISTS merge_train_landings (
  train_id text NOT NULL REFERENCES merge_trains(id) ON DELETE CASCADE,
  revision integer NOT NULL,
  dispatched jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (train_id, revision)
);
