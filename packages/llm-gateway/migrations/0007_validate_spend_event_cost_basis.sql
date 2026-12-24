-- Separate from 0006 so the scan runs after its ACCESS EXCLUSIVE lock is released. This takes
-- SHARE UPDATE EXCLUSIVE, which leaves reads and inserts running.
SET LOCAL lock_timeout = '5s';

ALTER TABLE spend_events VALIDATE CONSTRAINT spend_events_cost_basis_check;
