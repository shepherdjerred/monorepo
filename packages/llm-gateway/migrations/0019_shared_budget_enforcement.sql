SET LOCAL lock_timeout = '5s';

ALTER TABLE shared_budgets
  ADD COLUMN warning_only BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN billing_cycle_day SMALLINT,
  ADD COLUMN billing_account_id TEXT,
  ADD CONSTRAINT shared_budget_billing_scope CHECK (
    (billing_cycle_day IS NULL AND billing_account_id IS NULL) OR
    (provider IS NOT NULL AND period = 'monthly' AND billing_cycle_day IS NOT NULL
      AND billing_cycle_day BETWEEN 1 AND 31 AND billing_account_id IS NOT NULL
      AND btrim(billing_account_id) <> '' AND NOT warning_only)
  );

CREATE INDEX spend_events_provider_reported_budget_idx
  ON spend_events (provider, created_at)
  INCLUDE (cost_usd)
  WHERE billing_mode = 'api' AND cost_basis = 'provider_reported';
