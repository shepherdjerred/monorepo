-- The immutable command receipt holds the authenticated actor, reason and
-- ordered heads. A later train-assign event spends the request, including
-- assignment by a previous Hub version or a refill that later defers it.
CREATE TABLE IF NOT EXISTS merge_admission_priority (
  batch_id text NOT NULL REFERENCES merge_batches(id),
  attempt integer NOT NULL,
  batch_revision integer NOT NULL,
  request_id uuid NOT NULL UNIQUE REFERENCES merge_requests(request_id)
    DEFERRABLE INITIALLY DEFERRED,
  requested_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (batch_id, attempt)
);
CREATE INDEX IF NOT EXISTS merge_priority_expiry ON merge_admission_priority (expires_at);
