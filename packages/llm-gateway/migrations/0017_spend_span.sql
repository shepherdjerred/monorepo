-- Names the span of a turn, and with it the turn's archive. A nullable column without a default
-- rewrites no rows, and the previous release keeps serving. Older turns stay NULL.
SET LOCAL lock_timeout = '5s';

ALTER TABLE spend_events ADD COLUMN span_id TEXT;
