-- When a player built the gate, in epoch milliseconds. NULL for gates built before
-- this was recorded, and for gates found again from their sign.
ALTER TABLE mechanics_stargate_gate ADD COLUMN built_at BIGINT;
