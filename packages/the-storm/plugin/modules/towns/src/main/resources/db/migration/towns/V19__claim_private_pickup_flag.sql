-- Claims may keep dropped items for their own players. The check on the flag column did not allow
-- PRIVATE_PICKUP, so rebuild the table with it; every flag already on keeps its row.
CREATE TABLE towns_claim_flag_next (
    world   TEXT    NOT NULL,
    chunk_x INTEGER NOT NULL,
    chunk_z INTEGER NOT NULL,
    flag    TEXT    NOT NULL CHECK (flag IN (
        'PVP', 'EXPLOSIONS', 'FIRE_SPREAD', 'MOB_GRIEFING',
        'PUBLIC_BUILD', 'PUBLIC_CONTAINERS', 'PUBLIC_SWITCHES', 'PUBLIC_ENTITIES',
        'FRIENDS', 'PRIVATE_PICKUP')),
    PRIMARY KEY (world, chunk_x, chunk_z, flag),
    FOREIGN KEY (world, chunk_x, chunk_z)
        REFERENCES towns_claim (world, chunk_x, chunk_z) ON DELETE CASCADE
);

INSERT INTO towns_claim_flag_next (world, chunk_x, chunk_z, flag)
SELECT world, chunk_x, chunk_z, flag FROM towns_claim_flag;

DROP TABLE towns_claim_flag;

ALTER TABLE towns_claim_flag_next RENAME TO towns_claim_flag;
