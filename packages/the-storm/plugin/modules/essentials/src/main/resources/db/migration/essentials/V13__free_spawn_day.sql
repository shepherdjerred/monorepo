-- Calendar day (ISO YYYY-MM-DD in the configured reset timezone) of a daily free /spawn arrival.
ALTER TABLE essentials_teleport_confirmations ADD COLUMN free_spawn_day TEXT;
CREATE INDEX essentials_free_spawn_day
ON essentials_teleport_confirmations (player, free_spawn_day)
WHERE free_spawn_day IS NOT NULL;
