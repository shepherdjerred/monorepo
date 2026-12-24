-- Constant defaults and NOT VALID keep this to catalog updates: the ACCESS EXCLUSIVE lock is held
-- only for the statement, never for a table rewrite or scan. The timeout stops a long-running
-- reader from queueing live inserts behind this lock; the pod restarts and tries again.
SET LOCAL lock_timeout = '5s';

ALTER TABLE spend_events
  ADD COLUMN response_model TEXT,
  ADD COLUMN service_tier TEXT,
  ADD COLUMN ttft_ms BIGINT,
  ADD COLUMN cache_write_5m_tokens BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN cache_write_1h_tokens BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN audio_input_tokens BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN cached_audio_input_tokens BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN audio_output_tokens BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN audio_duration_seconds DOUBLE PRECISION,
  ADD COLUMN web_search_requests INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN cost_basis_model TEXT,
  ADD COLUMN gross_catalog_cost_usd DOUBLE PRECISION,
  ADD COLUMN complimentary_discount_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  DROP CONSTRAINT spend_events_cost_basis_check,
  ADD CONSTRAINT spend_events_cost_basis_check
    CHECK (cost_basis IN ('unknown', 'not_applicable', 'catalog', 'provider_reported',
                          'api_equivalent', 'recorded')) NOT VALID;
