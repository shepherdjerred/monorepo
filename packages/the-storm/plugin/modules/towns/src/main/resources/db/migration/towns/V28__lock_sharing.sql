-- A town share names the settlement chosen when sharing. Do not add a foreign key:
-- dissolving a town must never erase a lock or transfer it to another settlement.
ALTER TABLE towns_lock ADD COLUMN shared_town_id TEXT;
ALTER TABLE towns_lock ADD COLUMN shared_nation_id TEXT;
ALTER TABLE towns_lock ADD COLUMN town_move INTEGER NOT NULL DEFAULT 0 CHECK (town_move IN (0,1));
ALTER TABLE towns_lock ADD COLUMN only_me INTEGER NOT NULL DEFAULT 0 CHECK (only_me IN (0,1));
ALTER TABLE towns_lock ADD COLUMN block_shape TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (block_shape IN ('UNKNOWN','CHEST','OTHER'));
ALTER TABLE towns_lock_trust ADD COLUMN expires_at BIGINT;

UPDATE towns_lock
SET shared_town_id = (SELECT town_id FROM towns_member WHERE player_id = towns_lock.owner_id)
WHERE shared_with_town = 1;
