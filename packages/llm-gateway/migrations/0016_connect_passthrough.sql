-- Subscription hosts whose CONNECT traffic is passed on without being decrypted or recorded.
CREATE TABLE connect_passthrough_hosts (
  host TEXT PRIMARY KEY CHECK (host = lower(host)),
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER record_policy_change AFTER INSERT OR UPDATE OR DELETE ON connect_passthrough_hosts
  FOR EACH ROW EXECUTE FUNCTION record_policy_change('connect_passthrough', 'host');
