CREATE TABLE fleet_hosts (
  host TEXT PRIMARY KEY,
  toolkit_version TEXT NOT NULL,
  proxy_enabled BOOLEAN NOT NULL,
  -- When the CA certificate that the host trusts expires. NULL when it has none.
  ca_not_after TIMESTAMPTZ,
  installed_clis JSONB NOT NULL,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
