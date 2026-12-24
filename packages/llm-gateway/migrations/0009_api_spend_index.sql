-- Shared budgets sum API spend on every request. Inserts wait while this builds, so it runs apart
-- from 0008 and covers only API rows.
SET LOCAL lock_timeout = '5s';

CREATE INDEX idx_spend_events_api_created ON spend_events (created_at)
  INCLUDE (provider, cost_usd) WHERE billing_mode = 'api';
