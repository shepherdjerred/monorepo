-- Initial schema for unified 1P LLM Gateway state, budgets, quotas, and trace archive index.

CREATE TABLE IF NOT EXISTS virtual_keys (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  workload TEXT NOT NULL,
  owner TEXT NOT NULL,
  allowed_providers JSONB NOT NULL DEFAULT '[]'::jsonb,
  allowed_models JSONB NOT NULL DEFAULT '[]'::jsonb,
  rpm_limit INTEGER,
  tpm_limit INTEGER,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS budgets (
  id UUID PRIMARY KEY,
  virtual_key_id UUID NOT NULL REFERENCES virtual_keys(id) ON DELETE CASCADE,
  period TEXT NOT NULL CHECK (period IN ('daily', 'weekly', 'monthly')),
  soft_limit_usd DOUBLE PRECISION,
  hard_limit_usd DOUBLE PRECISION NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (virtual_key_id, period)
);

CREATE TABLE IF NOT EXISTS spend_events (
  id UUID PRIMARY KEY,
  virtual_key_id UUID REFERENCES virtual_keys(id) ON DELETE SET NULL,
  caller TEXT NOT NULL,
  host TEXT NOT NULL,
  billing_mode TEXT NOT NULL CHECK (billing_mode IN ('api', 'subscription')),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  input_tokens BIGINT NOT NULL DEFAULT 0,
  cached_input_tokens BIGINT NOT NULL DEFAULT 0,
  cache_read_tokens BIGINT NOT NULL DEFAULT 0,
  cache_write_tokens BIGINT NOT NULL DEFAULT 0,
  output_tokens BIGINT NOT NULL DEFAULT 0,
  reasoning_tokens BIGINT NOT NULL DEFAULT 0,
  cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  status_code INTEGER NOT NULL,
  duration_ms BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_spend_events_created_at ON spend_events (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_spend_events_key_created ON spend_events (virtual_key_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_spend_events_provider_created ON spend_events (provider, created_at DESC);

CREATE TABLE IF NOT EXISTS model_aliases (
  alias TEXT PRIMARY KEY,
  target_provider TEXT NOT NULL,
  target_model TEXT NOT NULL,
  fallback_provider TEXT,
  fallback_model TEXT,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS kill_switches (
  id UUID PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('global', 'provider', 'model', 'virtual_key')),
  target TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (scope, target)
);

CREATE TABLE IF NOT EXISTS subscription_quotas (
  provider TEXT NOT NULL,
  account_key TEXT NOT NULL DEFAULT 'default',
  window_id TEXT NOT NULL,
  window_label TEXT NOT NULL,
  window_kind TEXT NOT NULL,
  used_percent DOUBLE PRECISION NOT NULL,
  resets_at TIMESTAMPTZ,
  plan_tier TEXT,
  credits_balance TEXT,
  source_cli TEXT NOT NULL,
  host TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (provider, account_key, window_id)
);

CREATE TABLE IF NOT EXISTS provider_priorities (
  provider TEXT PRIMARY KEY,
  priority INTEGER NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS trace_archive_index (
  trace_id TEXT NOT NULL,
  span_id TEXT NOT NULL,
  parent_span_id TEXT,
  billing_mode TEXT NOT NULL CHECK (billing_mode IN ('api', 'subscription')),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  caller TEXT NOT NULL,
  host TEXT NOT NULL,
  session_id TEXT,
  subject_kind TEXT,
  subject_id TEXT,
  archive_bucket TEXT NOT NULL,
  archive_key TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  compressed_bytes BIGINT NOT NULL,
  uncompressed_bytes BIGINT NOT NULL,
  input_tokens BIGINT NOT NULL DEFAULT 0,
  output_tokens BIGINT NOT NULL DEFAULT 0,
  cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  status_code INTEGER NOT NULL DEFAULT 200,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (trace_id, span_id)
);

CREATE INDEX IF NOT EXISTS idx_trace_archive_started_at ON trace_archive_index (started_at DESC);
CREATE INDEX IF NOT EXISTS idx_trace_archive_session ON trace_archive_index (session_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_trace_archive_provider ON trace_archive_index (provider, started_at DESC);
