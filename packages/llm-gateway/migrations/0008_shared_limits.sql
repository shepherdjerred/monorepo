-- New nullable column and new tables only, so replicas on the previous release keep serving.
SET LOCAL lock_timeout = '5s';

ALTER TABLE virtual_keys ADD COLUMN expires_at TIMESTAMPTZ;

-- Separate from `budgets`: the previous release cannot read a budget without a virtual key.
CREATE TABLE shared_budgets (
  id UUID PRIMARY KEY,
  -- NULL is the budget for every provider together.
  provider TEXT,
  period TEXT NOT NULL CHECK (period IN ('daily', 'weekly', 'monthly')),
  soft_limit_usd DOUBLE PRECISION,
  hard_limit_usd DOUBLE PRECISION NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE NULLS NOT DISTINCT (provider, period)
);

-- One row per key and second. UNLOGGED: losing a minute of counts in a crash is harmless.
CREATE UNLOGGED TABLE rate_limit_buckets (
  virtual_key_id UUID NOT NULL REFERENCES virtual_keys(id) ON DELETE CASCADE,
  bucket_start TIMESTAMPTZ NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0,
  token_count BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (virtual_key_id, bucket_start)
);
