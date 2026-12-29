-- A town keeps its founding location even if the original claim is later released.
-- Camps acquire a center on charter, using their oldest remaining claim.
CREATE TABLE towns_center (
    town_id TEXT NOT NULL PRIMARY KEY REFERENCES towns_town(id) ON DELETE CASCADE,
    world TEXT NOT NULL,
    chunk_x INTEGER NOT NULL,
    chunk_z INTEGER NOT NULL
);
INSERT INTO towns_center (town_id, world, chunk_x, chunk_z)
SELECT town_id, world, chunk_x, chunk_z FROM (
    SELECT c.town_id, c.world, c.chunk_x, c.chunk_z,
           row_number() OVER (
               PARTITION BY c.town_id ORDER BY c.claimed_at, c.world, c.chunk_x, c.chunk_z
           ) AS position
    FROM towns_claim c JOIN towns_town t ON c.town_id = t.id WHERE t.kind = 'TOWN'
) WHERE position = 1;
