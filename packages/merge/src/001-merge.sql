-- Single repository scope. All records belong to shepherdjerred/monorepo.
CREATE SEQUENCE IF NOT EXISTS merge_batch_number;

CREATE TABLE IF NOT EXISTS merge_batches (
  id text PRIMARY KEY,
  snapshot jsonb NOT NULL,
  available_at timestamptz NOT NULL DEFAULT now(),
  claimed text CHECK (claimed IN ('prepare', 'dispatch', 'reconcile')),
  state text GENERATED ALWAYS AS (snapshot->>'state') STORED NOT NULL,
  incident text GENERATED ALWAYS AS (snapshot->>'incidentId') STORED,
  CHECK ((snapshot->>'id') = id)
);

-- A lost response cannot release main. Only readback or definitive failure
-- may clear this constraint, including across multiple Hub replicas.
CREATE UNIQUE INDEX IF NOT EXISTS merge_single_writer ON merge_batches ((true))
  WHERE state IN ('dispatching', 'reconciling', 'unknown');

CREATE TABLE IF NOT EXISTS merge_reservations (
  pr bigint PRIMARY KEY,
  batch_id text NOT NULL REFERENCES merge_batches(id)
);

CREATE TABLE IF NOT EXISTS merge_events (
  batch_id text NOT NULL REFERENCES merge_batches(id),
  revision integer NOT NULL,
  attempt integer NOT NULL,
  actor text NOT NULL,
  event text NOT NULL,
  snapshot jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (batch_id, revision)
);

CREATE TABLE IF NOT EXISTS merge_requests (
  request_id uuid PRIMARY KEY,
  payload jsonb NOT NULL,
  batch_id text REFERENCES merge_batches(id)
);

CREATE TABLE IF NOT EXISTS merge_candidates (
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  base_sha text NOT NULL,
  members jsonb NOT NULL,
  UNIQUE (base_sha, members)
);
CREATE INDEX IF NOT EXISTS merge_candidate_members ON merge_candidates USING gin (members);
CREATE INDEX IF NOT EXISTS merge_active_batches ON merge_batches (state, available_at)
  WHERE state NOT IN ('needs-action','landed','merged','cancelled');

-- Position is computed at read time. A blocked attempt keeps its PRs but
-- consumes neither a queue position nor the sole dispatch slot.
CREATE OR REPLACE VIEW merge_queue AS
SELECT id, snapshot, claimed, available_at, state, incident, position
FROM merge_batches LEFT JOIN (
  SELECT id, row_number() OVER (
      ORDER BY (state IN ('dispatching','reconciling','unknown')) DESC,
        -- Instant strings omit trailing zeros, so text order can put .1009Z before .1Z.
        incident IS NOT NULL DESC, (snapshot->>'createdAt')::timestamptz, substring(id FROM 4)::bigint
    )::integer AS position
  FROM merge_batches
  WHERE state NOT IN ('needs-action','landed','merged','cancelled')
) active USING (id);
