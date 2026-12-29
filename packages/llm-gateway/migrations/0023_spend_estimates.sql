-- What a turn may have cost whose real cost is unknown. Budgets count it, and spend never does.
SET LOCAL lock_timeout = '5s';

-- Budget checks lock this view, then the totals, then spend_events. Without the view's lock first,
-- which also takes that of spend_events, they and this migration could wait for each other.
LOCK TABLE counted_spend IN ACCESS EXCLUSIVE MODE;

-- NULL for every turn so far, so nothing that a budget counts changes now. An estimate counts until
-- the budget's period ends or an operator clears it: these turns have no usage that the price
-- backfill could price. Not validated, since all rows are NULL.
ALTER TABLE spend_events
  ADD COLUMN estimated_cost_usd DOUBLE PRECISION,
  ADD CONSTRAINT spend_events_estimated_cost_usd_check
    CHECK (estimated_cost_usd >= 0 AND estimated_cost_usd < 'Infinity') NOT VALID;

-- Beside the costs, so replicas on the previous release read and check what they did before.
ALTER TABLE spend_daily_totals ADD COLUMN estimated_usd NUMERIC NOT NULL DEFAULT 0;

CREATE OR REPLACE VIEW counted_spend AS SELECT * FROM spend_events WHERE duplicate_of IS NULL;

-- The only place that says when an estimate counts: while the turn's cost is unknown.
CREATE FUNCTION open_estimate_usd(cost_basis TEXT, estimated_cost_usd DOUBLE PRECISION)
RETURNS NUMERIC LANGUAGE sql IMMUTABLE PARALLEL SAFE
RETURN CASE WHEN cost_basis = 'unknown' THEN COALESCE(estimated_cost_usd, 0)::numeric ELSE 0 END;

CREATE OR REPLACE FUNCTION count_added_spend() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO spend_daily_totals AS total
    (day, billing_mode, provider, virtual_key_id, cost_usd, estimated_usd)
  SELECT (created_at AT TIME ZONE 'UTC')::date, billing_mode, provider, virtual_key_id,
         SUM(cost_usd::numeric), SUM(open_estimate_usd(cost_basis, estimated_cost_usd))
  FROM new_rows
  WHERE duplicate_of IS NULL AND (billing_mode = 'api' OR virtual_key_id IS NOT NULL)
  GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4
  ON CONFLICT (day, billing_mode, provider, virtual_key_id)
    DO UPDATE SET cost_usd = total.cost_usd + EXCLUDED.cost_usd,
                  estimated_usd = total.estimated_usd + EXCLUDED.estimated_usd;
  RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION count_removed_spend() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO spend_daily_totals AS total
    (day, billing_mode, provider, virtual_key_id, cost_usd, estimated_usd)
  SELECT (created_at AT TIME ZONE 'UTC')::date, billing_mode, provider, virtual_key_id,
         -SUM(cost_usd::numeric), -SUM(open_estimate_usd(cost_basis, estimated_cost_usd))
  FROM old_rows
  WHERE duplicate_of IS NULL AND (billing_mode = 'api' OR virtual_key_id IS NOT NULL)
  GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4
  ON CONFLICT (day, billing_mode, provider, virtual_key_id)
    DO UPDATE SET cost_usd = total.cost_usd + EXCLUDED.cost_usd,
                  estimated_usd = total.estimated_usd + EXCLUDED.estimated_usd;
  RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION count_changed_spend() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO spend_daily_totals AS total
    (day, billing_mode, provider, virtual_key_id, cost_usd, estimated_usd)
  SELECT (created_at AT TIME ZONE 'UTC')::date, billing_mode, provider, virtual_key_id,
         SUM(cost), SUM(estimate)
  FROM (
    SELECT created_at, billing_mode, provider, virtual_key_id, cost_usd::numeric AS cost,
           open_estimate_usd(cost_basis, estimated_cost_usd) AS estimate
    FROM new_rows WHERE duplicate_of IS NULL
    UNION ALL
    SELECT created_at, billing_mode, provider, virtual_key_id, -cost_usd::numeric,
           -open_estimate_usd(cost_basis, estimated_cost_usd)
    FROM old_rows WHERE duplicate_of IS NULL
  ) AS changes WHERE billing_mode = 'api' OR virtual_key_id IS NOT NULL
  GROUP BY 1, 2, 3, 4 HAVING SUM(cost) <> 0 OR SUM(estimate) <> 0 ORDER BY 1, 2, 3, 4
  ON CONFLICT (day, billing_mode, provider, virtual_key_id)
    DO UPDATE SET cost_usd = total.cost_usd + EXCLUDED.cost_usd,
                  estimated_usd = total.estimated_usd + EXCLUDED.estimated_usd;
  RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION rebuild_spend_daily_totals() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  LOCK TABLE spend_events IN SHARE ROW EXCLUSIVE MODE;
  DELETE FROM spend_daily_totals;
  INSERT INTO spend_daily_totals
    (day, billing_mode, provider, virtual_key_id, cost_usd, estimated_usd)
  SELECT (created_at AT TIME ZONE 'UTC')::date, billing_mode, provider, virtual_key_id,
         SUM(cost_usd::numeric), SUM(open_estimate_usd(cost_basis, estimated_cost_usd))
  FROM counted_spend WHERE billing_mode = 'api' OR virtual_key_id IS NOT NULL
  GROUP BY 1, 2, 3, 4;
END
$$;
