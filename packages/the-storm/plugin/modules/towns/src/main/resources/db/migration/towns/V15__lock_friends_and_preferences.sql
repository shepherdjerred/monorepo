-- Friends may open locks their owner shares with them (open only, never break).
-- Every ordinary lock stored so far is shared once, the same way V14 shared them with
-- their owner's town: owners keep one to themselves with /lock friends off. Restored
-- historical locks have a towns_lock_restoration row and keep their recorded permissions.
ALTER TABLE towns_lock ADD COLUMN shared_with_friends INTEGER NOT NULL DEFAULT 0
    CHECK (shared_with_friends IN (0, 1));

UPDATE towns_lock
SET shared_with_friends = 1
WHERE NOT EXISTS (
    SELECT 1 FROM towns_lock_restoration
    WHERE towns_lock_restoration.lock_id = towns_lock.id
);

-- Per-player lock preferences. A missing row is every auto-lock switch on, new locks open
-- to the owner's town and friends, and the placement tip not yet shown. The old nolock
-- switch becomes the auto_lock master switch: nolock = 1 means auto_lock = 0.
CREATE TABLE towns_lock_mode_next (
    player_id            TEXT    NOT NULL PRIMARY KEY,
    persist              INTEGER NOT NULL CHECK (persist IN (0, 1)),
    auto_lock            INTEGER NOT NULL CHECK (auto_lock IN (0, 1)),
    auto_lock_containers INTEGER NOT NULL CHECK (auto_lock_containers IN (0, 1)),
    auto_lock_doors      INTEGER NOT NULL CHECK (auto_lock_doors IN (0, 1)),
    auto_lock_entities   INTEGER NOT NULL CHECK (auto_lock_entities IN (0, 1)),
    default_town         INTEGER NOT NULL CHECK (default_town IN (0, 1)),
    default_friends      INTEGER NOT NULL CHECK (default_friends IN (0, 1)),
    drop_transfer        INTEGER NOT NULL CHECK (drop_transfer IN (0, 1)),
    quiet                INTEGER NOT NULL CHECK (quiet IN (0, 1)),
    placement_tip_shown  INTEGER NOT NULL CHECK (placement_tip_shown IN (0, 1)),
    template_id          TEXT
);

-- Every player, including those with a row today, is told about the settings once.
INSERT INTO towns_lock_mode_next (
    player_id, persist, auto_lock, auto_lock_containers, auto_lock_doors, auto_lock_entities,
    default_town, default_friends, drop_transfer, quiet, placement_tip_shown, template_id)
SELECT player_id, persist, 1 - nolock, 1, 1, 1, 1, 1, drop_transfer, quiet, 0, template_id
FROM towns_lock_mode;

DROP TABLE towns_lock_mode;

ALTER TABLE towns_lock_mode_next RENAME TO towns_lock_mode;
