SET LOCAL lock_timeout = '5s';
SET LOCAL TIME ZONE 'UTC';

ALTER TABLE provider_balance_snapshots
ADD COLUMN observation_day_cost_usd DOUBLE PRECISION,
ADD COLUMN included_usd DOUBLE PRECISION CHECK (
    included_usd >= 0 AND included_usd < 'Infinity'::FLOAT8
),
ADD COLUMN purchased_usd DOUBLE PRECISION CHECK (
    purchased_usd >= 0 AND purchased_usd < 'Infinity'::FLOAT8
),
ADD COLUMN grant_usd DOUBLE PRECISION CHECK (
    grant_usd > 0 AND grant_usd < 'Infinity'::FLOAT8
),
ADD COLUMN grant_date DATE,
ADD COLUMN auto_reload BOOLEAN,
ADD COLUMN purchased_grants JSONB CHECK (
    jsonb_typeof(purchased_grants) = 'array'
);

ALTER TABLE provider_billed_daily
ADD COLUMN cost_observed BOOLEAN NOT NULL DEFAULT TRUE,
ADD COLUMN incentivized_by_model JSONB NOT NULL DEFAULT '{}'::JSONB,
ADD COLUMN incentivized_unclassified_tokens BIGINT NOT NULL DEFAULT 0,
ADD COLUMN reported_credit_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN incentive_observed BOOLEAN NOT NULL DEFAULT FALSE,
ADD COLUMN savings_estimated BOOLEAN NOT NULL DEFAULT FALSE;

-- Repair the seeded plans only. A synthetic grant dated the first belongs to
-- the cycle already underway that day. Keep original IDs, amounts and the
-- before/after audit trail. A grant on the corrected date wins any collision.
LOCK TABLE provider_credit_grants IN SHARE ROW EXCLUSIVE MODE;
CREATE TEMP TABLE corrected_cycles ON COMMIT DROP AS
SELECT provider, CASE provider WHEN 'openai' THEN 26 ELSE 20 END AS renewal
FROM subscription_plans
WHERE provider IN ('openai', 'anthropic') AND billing_cycle_day = 1;

CREATE TEMP TABLE corrected_monthly_grants ON COMMIT DROP AS
SELECT
    g.id, g.provider,
    g.granted_at
    - INTERVAL '1 month'
    + (c.renewal - 1) * INTERVAL '1 day' AS starts_at
FROM provider_credit_grants g JOIN corrected_cycles c USING (provider)
WHERE
    g.grant_type = 'monthly_subscription'
    AND g.granted_at = date_trunc('month', g.granted_at);

DELETE FROM provider_credit_grants g
USING corrected_monthly_grants c, provider_credit_grants existing
WHERE
    g.id = c.id AND existing.provider = c.provider
    AND existing.grant_type = 'monthly_subscription'
    AND existing.granted_at = c.starts_at;

UPDATE provider_credit_grants g
SET
    granted_at = c.starts_at,
    expires_at = c.starts_at + INTERVAL '1 month',
    updated_at = now()
FROM corrected_monthly_grants c WHERE g.id = c.id;

UPDATE subscription_plans p SET
    billing_cycle_day = c.renewal, updated_at = now()
FROM corrected_cycles c WHERE p.provider = c.provider;
