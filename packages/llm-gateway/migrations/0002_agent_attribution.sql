-- Agent attribution columns and partial indexes for spend_events and trace_archive_index.

ALTER TABLE spend_events
  ADD COLUMN IF NOT EXISTS launch_id TEXT,
  ADD COLUMN IF NOT EXISTS hc_terminal TEXT,
  ADD COLUMN IF NOT EXISTS agent_key TEXT,
  ADD COLUMN IF NOT EXISTS session_id TEXT,
  ADD COLUMN IF NOT EXISTS trace_id TEXT;

CREATE INDEX IF NOT EXISTS idx_spend_events_launch_created
  ON spend_events (launch_id, created_at DESC)
  WHERE launch_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_spend_events_agent_key_created
  ON spend_events (agent_key, created_at DESC)
  WHERE agent_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_spend_events_session_created
  ON spend_events (session_id, created_at DESC)
  WHERE session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_spend_events_host_terminal_created
  ON spend_events (host, hc_terminal, created_at DESC)
  WHERE hc_terminal IS NOT NULL;

ALTER TABLE trace_archive_index
  ADD COLUMN IF NOT EXISTS launch_id TEXT,
  ADD COLUMN IF NOT EXISTS hc_terminal TEXT,
  ADD COLUMN IF NOT EXISTS agent_key TEXT;

CREATE INDEX IF NOT EXISTS idx_trace_archive_launch_started
  ON trace_archive_index (launch_id, started_at DESC)
  WHERE launch_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_trace_archive_agent_key_started
  ON trace_archive_index (agent_key, started_at DESC)
  WHERE agent_key IS NOT NULL;
