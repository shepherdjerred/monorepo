CREATE TABLE anthropic_batches (
  id UUID PRIMARY KEY,
  virtual_key_id UUID NOT NULL REFERENCES virtual_keys(id) ON DELETE RESTRICT,
  caller TEXT NOT NULL,
  host TEXT NOT NULL,
  anthropic_version TEXT NOT NULL,
  anthropic_beta TEXT,
  provider_batch_id TEXT UNIQUE,
  reserved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  next_probe_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ,
  settled_at TIMESTAMPTZ,
  released_at TIMESTAMPTZ,
  recovery_note TEXT,
  CHECK (released_at IS NULL OR provider_batch_id IS NULL)
);

CREATE INDEX anthropic_batches_owner_idx ON anthropic_batches (virtual_key_id);
CREATE INDEX anthropic_batches_pending_idx ON anthropic_batches (next_probe_at)
  WHERE provider_batch_id IS NOT NULL AND settled_at IS NULL;

CREATE TABLE anthropic_batch_items (
  batch_id UUID NOT NULL REFERENCES anthropic_batches(id) ON DELETE CASCADE,
  custom_id TEXT NOT NULL,
  reserved_cost_usd DOUBLE PRECISION NOT NULL
    CHECK (reserved_cost_usd >= 0 AND reserved_cost_usd < 'Infinity'::DOUBLE PRECISION),
  outcome TEXT CHECK (outcome IN ('succeeded', 'errored', 'canceled', 'expired')),
  spend_event_id UUID UNIQUE REFERENCES spend_events(id),
  PRIMARY KEY (batch_id, custom_id),
  CHECK ((outcome IS NOT DISTINCT FROM 'succeeded') = (spend_event_id IS NOT NULL))
);
