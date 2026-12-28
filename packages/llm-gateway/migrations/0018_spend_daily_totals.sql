-- Budgets add up days instead of turns. Triggers keep the totals, so replicas on the previous
-- release and changes made in SQL count too. Reads go on while this runs, and recorded spend waits
-- for it.
SET LOCAL lock_timeout = '5s';

-- What can count against a budget: API spend, and all spend of a key. NUMERIC, because adding and
-- subtracting floating-point costs would drift.
CREATE TABLE spend_daily_totals (
  day DATE NOT NULL,
  billing_mode TEXT NOT NULL,
  provider TEXT NOT NULL,
  -- NULL is spend without a key, or whose key was deleted.
  virtual_key_id UUID,
  cost_usd NUMERIC NOT NULL,
  UNIQUE NULLS NOT DISTINCT (day, billing_mode, provider, virtual_key_id)
) WITH (fillfactor = 50);

-- What budgets add up. If totals are ever wrong, an operator changes this row; see the README.
CREATE TABLE budget_sums (source TEXT NOT NULL CHECK (source IN ('totals', 'turns')));
CREATE UNIQUE INDEX budget_sums_single_row ON budget_sums ((TRUE));
INSERT INTO budget_sums VALUES ('totals');
CREATE TRIGGER record_policy_change AFTER INSERT OR UPDATE OR DELETE ON budget_sums
  FOR EACH ROW EXECUTE FUNCTION record_policy_change('budget_sums', 'source');

-- Each statement changes its totals in the order of the unique index, so that two statements that
-- change several cannot wait for each other.
CREATE FUNCTION count_added_spend() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO spend_daily_totals AS total
  SELECT (created_at AT TIME ZONE 'UTC')::date, billing_mode, provider, virtual_key_id,
         SUM(cost_usd::numeric)
  FROM new_rows WHERE billing_mode = 'api' OR virtual_key_id IS NOT NULL
  GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4
  ON CONFLICT (day, billing_mode, provider, virtual_key_id)
    DO UPDATE SET cost_usd = total.cost_usd + EXCLUDED.cost_usd;
  RETURN NULL;
END
$$;

CREATE FUNCTION count_removed_spend() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO spend_daily_totals AS total
  SELECT (created_at AT TIME ZONE 'UTC')::date, billing_mode, provider, virtual_key_id,
         -SUM(cost_usd::numeric)
  FROM old_rows WHERE billing_mode = 'api' OR virtual_key_id IS NOT NULL
  GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4
  ON CONFLICT (day, billing_mode, provider, virtual_key_id)
    DO UPDATE SET cost_usd = total.cost_usd + EXCLUDED.cost_usd;
  RETURN NULL;
END
$$;

CREATE FUNCTION count_changed_spend() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO spend_daily_totals AS total
  SELECT (created_at AT TIME ZONE 'UTC')::date, billing_mode, provider, virtual_key_id, SUM(change)
  FROM (
    SELECT created_at, billing_mode, provider, virtual_key_id, cost_usd::numeric AS change
    FROM new_rows
    UNION ALL
    SELECT created_at, billing_mode, provider, virtual_key_id, -cost_usd::numeric FROM old_rows
  ) AS changes WHERE billing_mode = 'api' OR virtual_key_id IS NOT NULL
  GROUP BY 1, 2, 3, 4 HAVING SUM(change) <> 0 ORDER BY 1, 2, 3, 4
  ON CONFLICT (day, billing_mode, provider, virtual_key_id)
    DO UPDATE SET cost_usd = total.cost_usd + EXCLUDED.cost_usd;
  RETURN NULL;
END
$$;

-- Counts every turn again. Spend that is being recorded waits.
CREATE FUNCTION rebuild_spend_daily_totals() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  LOCK TABLE spend_events IN SHARE ROW EXCLUSIVE MODE;
  DELETE FROM spend_daily_totals;
  INSERT INTO spend_daily_totals
  SELECT (created_at AT TIME ZONE 'UTC')::date, billing_mode, provider, virtual_key_id,
         SUM(cost_usd::numeric)
  FROM spend_events WHERE billing_mode = 'api' OR virtual_key_id IS NOT NULL
  GROUP BY 1, 2, 3, 4;
END
$$;

-- TRUNCATE fires no other trigger.
CREATE FUNCTION forget_spend() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM spend_daily_totals;
  RETURN NULL;
END
$$;

-- The first of these keeps other writers out until the transaction ends, so no turn is missed
-- between the triggers and the count.
CREATE TRIGGER count_added_spend AFTER INSERT ON spend_events
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION count_added_spend();
CREATE TRIGGER count_removed_spend AFTER DELETE ON spend_events
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION count_removed_spend();
CREATE TRIGGER count_changed_spend AFTER UPDATE ON spend_events
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION count_changed_spend();
CREATE TRIGGER forget_spend AFTER TRUNCATE ON spend_events
  FOR EACH STATEMENT EXECUTE FUNCTION forget_spend();

SELECT rebuild_spend_daily_totals();
