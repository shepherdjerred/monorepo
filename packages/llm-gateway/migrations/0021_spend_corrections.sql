-- Some calls were recorded more than once by an earlier import. Such a row names the row that stays
-- counted. Clearing the column counts it again; nothing else about it changes.
SET LOCAL lock_timeout = '5s';

ALTER TABLE spend_events
  ADD COLUMN duplicate_of UUID,
  -- If the counted row goes, its duplicate counts again, so the call is never lost.
  ADD CONSTRAINT spend_events_duplicate_of_fkey FOREIGN KEY (duplicate_of)
    REFERENCES spend_events (id) ON DELETE SET NULL NOT VALID,
  -- A turn of a key was recorded by the gateway itself, so it always counts against the key's budget.
  ADD CONSTRAINT spend_events_duplicate_of_check
    CHECK (duplicate_of IS NULL OR (virtual_key_id IS NULL AND duplicate_of <> id)) NOT VALID,
  -- Set when billing_mode was recorded wrongly and corrected: what it was before.
  ADD COLUMN recorded_billing_mode TEXT,
  ADD CONSTRAINT spend_events_recorded_billing_mode_check
    CHECK (recorded_billing_mode IS NULL OR (virtual_key_id IS NULL
      AND recorded_billing_mode IN ('api', 'subscription')
      AND recorded_billing_mode <> billing_mode)) NOT VALID;

CREATE INDEX spend_events_duplicate_of_idx ON spend_events (duplicate_of)
  WHERE duplicate_of IS NOT NULL;

-- What reports and totals read. A later column of spend_events needs a new version of this view.
CREATE VIEW counted_spend AS SELECT * FROM spend_events WHERE duplicate_of IS NULL;

CREATE OR REPLACE FUNCTION count_added_spend() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO spend_daily_totals AS total
  SELECT (created_at AT TIME ZONE 'UTC')::date, billing_mode, provider, virtual_key_id,
         SUM(cost_usd::numeric)
  FROM new_rows
  WHERE duplicate_of IS NULL AND (billing_mode = 'api' OR virtual_key_id IS NOT NULL)
  GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4
  ON CONFLICT (day, billing_mode, provider, virtual_key_id)
    DO UPDATE SET cost_usd = total.cost_usd + EXCLUDED.cost_usd;
  RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION count_removed_spend() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO spend_daily_totals AS total
  SELECT (created_at AT TIME ZONE 'UTC')::date, billing_mode, provider, virtual_key_id,
         -SUM(cost_usd::numeric)
  FROM old_rows
  WHERE duplicate_of IS NULL AND (billing_mode = 'api' OR virtual_key_id IS NOT NULL)
  GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4
  ON CONFLICT (day, billing_mode, provider, virtual_key_id)
    DO UPDATE SET cost_usd = total.cost_usd + EXCLUDED.cost_usd;
  RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION count_changed_spend() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO spend_daily_totals AS total
  SELECT (created_at AT TIME ZONE 'UTC')::date, billing_mode, provider, virtual_key_id, SUM(change)
  FROM (
    SELECT created_at, billing_mode, provider, virtual_key_id, cost_usd::numeric AS change
    FROM new_rows WHERE duplicate_of IS NULL
    UNION ALL
    SELECT created_at, billing_mode, provider, virtual_key_id, -cost_usd::numeric
    FROM old_rows WHERE duplicate_of IS NULL
  ) AS changes WHERE billing_mode = 'api' OR virtual_key_id IS NOT NULL
  GROUP BY 1, 2, 3, 4 HAVING SUM(change) <> 0 ORDER BY 1, 2, 3, 4
  ON CONFLICT (day, billing_mode, provider, virtual_key_id)
    DO UPDATE SET cost_usd = total.cost_usd + EXCLUDED.cost_usd;
  RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION rebuild_spend_daily_totals() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  LOCK TABLE spend_events IN SHARE ROW EXCLUSIVE MODE;
  DELETE FROM spend_daily_totals;
  INSERT INTO spend_daily_totals
  SELECT (created_at AT TIME ZONE 'UTC')::date, billing_mode, provider, virtual_key_id,
         SUM(cost_usd::numeric)
  FROM counted_spend WHERE billing_mode = 'api' OR virtual_key_id IS NOT NULL
  GROUP BY 1, 2, 3, 4;
END
$$;
