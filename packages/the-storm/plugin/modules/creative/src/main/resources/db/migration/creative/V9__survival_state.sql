ALTER TABLE creative_bodies ADD COLUMN survival_state TEXT NOT NULL DEFAULT '';
-- Each module can be installed independently. Shared ownership is exclusive by player.
CREATE TABLE IF NOT EXISTS storm_snapshot_owner (
  player TEXT PRIMARY KEY NOT NULL,
  mode TEXT NOT NULL
);
INSERT INTO storm_snapshot_owner(player, mode)
SELECT player, 'creative' FROM creative_bodies WHERE role = 'survival'
ON CONFLICT(player) DO UPDATE SET mode = 'conflict';
