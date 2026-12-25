-- Constant defaults, so neither table is rewritten. The previous release names its columns in every
-- insert and update, so it keeps working and leaves these alone.
SET LOCAL lock_timeout = '5s';

ALTER TABLE model_aliases
  -- Ordered [{"provider", "model"}]. Replaces fallback_provider and fallback_model when not empty.
  ADD COLUMN fallback_chain JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(fallback_chain) = 'array'),
  ADD COLUMN retry_on_statuses JSONB NOT NULL DEFAULT '[429, 500, 502, 503, 529]'::jsonb
    CHECK (jsonb_typeof(retry_on_statuses) = 'array');

-- How many targets were passed over before the one that answered.
ALTER TABLE spend_events ADD COLUMN fallback_count SMALLINT NOT NULL DEFAULT 0;
