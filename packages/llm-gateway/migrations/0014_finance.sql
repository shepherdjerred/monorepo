-- Subscription fees, the API credit they include, and what providers say they billed.
CREATE TABLE subscription_plans (
  provider TEXT PRIMARY KEY,
  plan_name TEXT NOT NULL,
  monthly_fee_usd DOUBLE PRECISION NOT NULL CHECK (monthly_fee_usd >= 0),
  included_api_credit_usd DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (included_api_credit_usd >= 0),
  -- Unused credit lasts `credit_ttl_months`, or for good without one, instead of one cycle.
  credit_rollover BOOLEAN NOT NULL DEFAULT FALSE,
  credit_ttl_months INTEGER CHECK (credit_ttl_months > 0),
  -- The UTC day of the month on which a cycle starts. Every month has 28 days.
  billing_cycle_day INTEGER NOT NULL DEFAULT 1 CHECK (billing_cycle_day BETWEEN 1 AND 28),
  -- Free tokens a day in return for sharing data.
  complimentary_flagship_daily_tokens BIGINT NOT NULL DEFAULT 0,
  complimentary_mini_daily_tokens BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO subscription_plans
  (provider, plan_name, monthly_fee_usd, included_api_credit_usd, credit_rollover,
   credit_ttl_months, complimentary_flagship_daily_tokens, complimentary_mini_daily_tokens)
VALUES
  ('openai', 'ChatGPT Pro 200', 200, 200, FALSE, NULL, 1000000, 10000000),
  ('anthropic', 'Claude Ultra', 200, 200, FALSE, NULL, 0, 0),
  ('google', 'Google AI Ultra 20x', 200, 100, TRUE, 12, 0, 0),
  ('xai', 'Grok Build', 30, 0, FALSE, NULL, 0, 0),
  ('meta', 'Muse Code', 15, 0, FALSE, NULL, 0, 0),
  ('groq', 'Pay as you go', 0, 0, FALSE, NULL, 0, 0);

CREATE TABLE provider_credit_grants (
  id UUID PRIMARY KEY,
  provider TEXT NOT NULL,
  grant_type TEXT NOT NULL CHECK (grant_type IN ('monthly_subscription', 'prepaid', 'promo')),
  amount_usd DOUBLE PRECISION NOT NULL CHECK (amount_usd > 0),
  granted_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ CHECK (expires_at > granted_at),
  note TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX provider_credit_grants_monthly_idx
  ON provider_credit_grants (provider, granted_at) WHERE grant_type = 'monthly_subscription';

CREATE TABLE provider_billed_daily (
  day DATE NOT NULL,
  provider TEXT NOT NULL,
  account_id TEXT NOT NULL,
  account_name TEXT NOT NULL,
  account_status TEXT NOT NULL CHECK (account_status IN ('active', 'archived')),
  -- What the day's use cost after free daily tokens and before included credit.
  billed_usd DOUBLE PRECISION NOT NULL,
  -- The provider has counted the whole day. Until then the gateway's own cost counts.
  is_complete BOOLEAN NOT NULL DEFAULT FALSE,
  standard_input_tokens BIGINT NOT NULL DEFAULT 0,
  cached_input_tokens BIGINT NOT NULL DEFAULT 0,
  output_tokens BIGINT NOT NULL DEFAULT 0,
  incentivized_flagship_tokens BIGINT NOT NULL DEFAULT 0,
  incentivized_mini_tokens BIGINT NOT NULL DEFAULT 0,
  incentivized_savings_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (provider, day, account_id)
);

CREATE TRIGGER record_policy_change AFTER INSERT OR UPDATE OR DELETE ON subscription_plans
  FOR EACH ROW EXECUTE FUNCTION record_policy_change('subscription_plan', 'provider');
CREATE TRIGGER record_policy_change AFTER INSERT OR UPDATE OR DELETE ON provider_credit_grants
  FOR EACH ROW EXECUTE FUNCTION record_policy_change('credit_grant', 'id');
