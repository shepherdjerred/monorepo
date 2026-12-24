-- The price backfill walks unpriced rows only. Inserts wait while this builds, so it runs apart
-- from 0014.
SET LOCAL lock_timeout = '5s';

CREATE INDEX idx_spend_events_unpriced ON spend_events (created_at, id)
  WHERE cost_basis = 'unknown' OR (cost_basis IS NULL AND cost_usd = 0.0);
