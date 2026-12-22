ALTER TABLE anthropic_batches
  ADD COLUMN reconcile_lease_token UUID,
  ADD COLUMN reconcile_lease_until TIMESTAMPTZ,
  ADD COLUMN reconcile_failed BOOLEAN NOT NULL DEFAULT FALSE,
  ADD CHECK ((reconcile_lease_token IS NULL) = (reconcile_lease_until IS NULL));

CREATE INDEX anthropic_batches_active_reconcile_idx
  ON anthropic_batches (reconcile_lease_until) WHERE reconcile_lease_until IS NOT NULL;
