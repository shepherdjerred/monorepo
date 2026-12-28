CREATE TABLE provider_balance_snapshots (
  id UUID PRIMARY KEY,
  provider TEXT NOT NULL,
  account_id TEXT NOT NULL CHECK (length(btrim(account_id)) BETWEEN 1 AND 200),
  observed_at TIMESTAMPTZ NOT NULL,
  through_date DATE,
  balance_usd DOUBLE PRECISION NOT NULL CHECK (balance_usd >= 0 AND balance_usd < 'Infinity'::double precision),
  source TEXT NOT NULL CHECK (source IN ('console', 'statement', 'provider_api')),
  expires_at TIMESTAMPTZ,
  UNIQUE (provider, account_id, observed_at)
);

CREATE TRIGGER record_policy_change AFTER INSERT ON provider_balance_snapshots
  FOR EACH ROW EXECUTE FUNCTION record_policy_change('balance_snapshot', 'id');
