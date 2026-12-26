-- Finds the turns of a session known only by its trace. Inserts wait while this builds, so it runs
-- apart from 0012 and covers only the rows that have no better key.
SET LOCAL lock_timeout = '5s';

CREATE INDEX idx_spend_events_trace_created ON spend_events (trace_id, created_at)
  WHERE session_id IS NULL AND launch_id IS NULL AND trace_id IS NOT NULL;
