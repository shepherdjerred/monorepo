-- Autonomous Merge Train state (Phase 1, FM-1088).
CREATE SEQUENCE IF NOT EXISTS merge_train_number;

CREATE TABLE IF NOT EXISTS merge_trains (
  id text PRIMARY KEY,
  snapshot jsonb NOT NULL,
  available_at timestamptz NOT NULL DEFAULT now(),
  claimed text CHECK (claimed IN ('assemble', 'verify', 'land', 'reconcile', 'cleanup')),
  state text GENERATED ALWAYS AS (snapshot->>'state') STORED NOT NULL,
  base_sha text GENERATED ALWAYS AS (snapshot->>'baseSha') STORED NOT NULL,
  branch_name text GENERATED ALWAYS AS (snapshot->>'branchName') STORED,
  branch_cleaned boolean NOT NULL DEFAULT false,
  CHECK ((snapshot->>'id') = id)
);

-- At most one Merge Train may write to main at a time across all Hub replicas.
CREATE UNIQUE INDEX IF NOT EXISTS merge_train_single_lander ON merge_trains ((true))
  WHERE state IN ('landing', 'reconciling', 'unknown');

CREATE INDEX IF NOT EXISTS merge_trains_active ON merge_trains (state, available_at)
  WHERE state NOT IN ('merged', 'bisected', 'failed', 'cancelled') OR (branch_name IS NOT NULL AND NOT branch_cleaned);

CREATE TABLE IF NOT EXISTS merge_train_members (
  train_id text NOT NULL REFERENCES merge_trains(id) ON DELETE CASCADE,
  batch_id text NOT NULL REFERENCES merge_batches(id),
  position integer NOT NULL,
  status text NOT NULL CHECK (status IN ('included', 'evicted_conflict', 'landed', 'bisected', 'aborted', 'needs_action')),
  PRIMARY KEY (train_id, batch_id)
);

CREATE INDEX IF NOT EXISTS merge_train_members_batch ON merge_train_members (batch_id);

CREATE TABLE IF NOT EXISTS merge_train_events (
  train_id text NOT NULL REFERENCES merge_trains(id) ON DELETE CASCADE,
  revision integer NOT NULL,
  attempt integer NOT NULL,
  actor text NOT NULL,
  event text NOT NULL,
  snapshot jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (train_id, revision)
);

-- Rolling cursor for bounded stale-main-proof backfill so permanently uncovered
-- rows at the head of the backlog do not starve newer merged:failed entries.
CREATE TABLE IF NOT EXISTS merge_stale_main_cursors (
  kind text PRIMARY KEY CHECK (kind IN ('batch', 'train')),
  pipeline_id bigint,
  row_id text NOT NULL
);
