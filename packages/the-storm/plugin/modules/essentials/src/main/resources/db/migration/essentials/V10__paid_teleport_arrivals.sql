-- Legacy confirmations did not distinguish paid travel from free trips.
ALTER TABLE essentials_teleport_confirmations ADD COLUMN paid_arrived_at BIGINT;
CREATE INDEX essentials_paid_teleport_arrivals
ON essentials_teleport_confirmations (player, paid_arrived_at DESC)
WHERE paid_arrived_at IS NOT NULL;
