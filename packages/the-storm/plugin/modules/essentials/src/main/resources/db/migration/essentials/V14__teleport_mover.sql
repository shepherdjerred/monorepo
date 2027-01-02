-- A TPA payer can be different from the player whose file contains arrival proof.
ALTER TABLE essentials_teleport_attempts ADD COLUMN mover TEXT;
