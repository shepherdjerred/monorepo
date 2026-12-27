-- New nullable or defaulted columns and one new table, so the previous release keeps serving.
SET LOCAL lock_timeout = '5s';

-- Writing a budget locks budgets and then virtual_keys, for its foreign key. Take them in the same
-- order: the other way round deadlocks with a replica on the previous release that saves a budget.
LOCK TABLE budgets IN SHARE ROW EXCLUSIVE MODE;

ALTER TABLE virtual_keys
  ADD COLUMN description TEXT NOT NULL DEFAULT '',
  ADD COLUMN tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN last_used_at TIMESTAMPTZ,
  ADD COLUMN rotated_at TIMESTAMPTZ,
  ADD COLUMN previous_key_hash TEXT,
  ADD COLUMN previous_key_expires_at TIMESTAMPTZ,
  -- The row stays because spend and batches refer to it. Its hash is replaced, so that it cannot
  -- authenticate even if a replica on the previous release enables it again.
  ADD COLUMN deleted_at TIMESTAMPTZ;

CREATE UNIQUE INDEX virtual_keys_previous_hash_idx ON virtual_keys (previous_key_hash)
  WHERE previous_key_hash IS NOT NULL;

CREATE TABLE policy_audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  diff JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX policy_audit_log_created_idx ON policy_audit_log (created_at DESC, id DESC);
CREATE INDEX policy_audit_log_resource_idx
  ON policy_audit_log (resource_type, resource_id, created_at DESC);

-- A trigger commits the entry with the change itself, and also records changes made by replicas on
-- the previous release or directly in SQL. Its arguments are the resource name and its key column.
CREATE FUNCTION record_policy_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  unlogged CONSTANT TEXT[] := ARRAY['key_hash', 'previous_key_hash', 'last_used_at', 'updated_at'];
  before JSONB := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) - unlogged END;
  after JSONB := CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW) - unlogged END;
BEGIN
  IF before IS NOT DISTINCT FROM after THEN
    RETURN NULL;
  END IF;
  INSERT INTO policy_audit_log (actor, action, resource_type, resource_id, diff)
  VALUES (
    COALESCE(NULLIF(current_setting('llm_gateway.actor', TRUE), ''), 'unattributed'),
    CASE
      WHEN TG_OP = 'INSERT' THEN 'create'
      WHEN TG_OP = 'DELETE' THEN 'delete'
      WHEN before->>'deleted_at' IS DISTINCT FROM after->>'deleted_at' THEN 'delete'
      WHEN before->>'rotated_at' IS DISTINCT FROM after->>'rotated_at' THEN 'rotate'
      ELSE 'update'
    END,
    TG_ARGV[0],
    COALESCE(after, before)->>TG_ARGV[1],
    jsonb_build_object('before', before, 'after', after)
  );
  RETURN NULL;
END
$$;

CREATE TRIGGER record_policy_change AFTER INSERT OR UPDATE OR DELETE ON virtual_keys
  FOR EACH ROW EXECUTE FUNCTION record_policy_change('virtual_key', 'id');
CREATE TRIGGER record_policy_change AFTER INSERT OR UPDATE OR DELETE ON budgets
  FOR EACH ROW EXECUTE FUNCTION record_policy_change('budget', 'id');
CREATE TRIGGER record_policy_change AFTER INSERT OR UPDATE OR DELETE ON shared_budgets
  FOR EACH ROW EXECUTE FUNCTION record_policy_change('shared_budget', 'id');
CREATE TRIGGER record_policy_change AFTER INSERT OR UPDATE OR DELETE ON model_aliases
  FOR EACH ROW EXECUTE FUNCTION record_policy_change('alias', 'alias');
CREATE TRIGGER record_policy_change AFTER INSERT OR UPDATE OR DELETE ON kill_switches
  FOR EACH ROW EXECUTE FUNCTION record_policy_change('kill_switch', 'id');
CREATE TRIGGER record_policy_change AFTER INSERT OR UPDATE OR DELETE ON provider_priorities
  FOR EACH ROW EXECUTE FUNCTION record_policy_change('provider_priority', 'provider');
