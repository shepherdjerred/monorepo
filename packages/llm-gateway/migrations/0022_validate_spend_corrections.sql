-- Separate from 0019 so the scan runs after its ACCESS EXCLUSIVE lock is released.
SET LOCAL lock_timeout = '5s';

ALTER TABLE spend_events VALIDATE CONSTRAINT spend_events_duplicate_of_fkey;
ALTER TABLE spend_events VALIDATE CONSTRAINT spend_events_duplicate_of_check;
ALTER TABLE spend_events VALIDATE CONSTRAINT spend_events_recorded_billing_mode_check;
