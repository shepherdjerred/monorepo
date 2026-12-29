-- Existing enabled flags, named claim trust and guest passes remain in their original tables.
-- New changes are append-only. Active pointers disappear on departure, unclaim or town deletion.
CREATE TABLE towns_land_receipt (
    operation TEXT NOT NULL PRIMARY KEY,
    actor TEXT NOT NULL,
    town_id TEXT NOT NULL,
    target TEXT NOT NULL,
    scope TEXT NOT NULL,
    world TEXT NOT NULL,
    chunk_x INTEGER NOT NULL,
    chunk_z INTEGER NOT NULL,
    changed_at BIGINT NOT NULL,
    expires_at BIGINT,
    revoked INTEGER NOT NULL CHECK(revoked IN (0,1)),
    previous TEXT REFERENCES towns_land_receipt(operation),
    reason TEXT NOT NULL
);
CREATE INDEX towns_land_receipt_target ON towns_land_receipt(town_id,target,changed_at);

CREATE TABLE towns_land_current (
    town_id TEXT NOT NULL REFERENCES towns_town(id) ON DELETE CASCADE,
    target TEXT NOT NULL,
    scope TEXT NOT NULL,
    world TEXT NOT NULL,
    chunk_x INTEGER NOT NULL,
    chunk_z INTEGER NOT NULL,
    operation TEXT NOT NULL UNIQUE REFERENCES towns_land_receipt(operation),
    PRIMARY KEY(town_id,target,scope,world,chunk_x,chunk_z)
);
