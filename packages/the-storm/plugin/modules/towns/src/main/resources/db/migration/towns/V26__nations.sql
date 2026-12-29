-- Keep accepted pairs exactly as they were. No alliance chain becomes a nation.
CREATE TABLE towns_alliance_notice (player_id TEXT NOT NULL PRIMARY KEY);
INSERT INTO towns_alliance_notice (player_id)
SELECT DISTINCT m.player_id
FROM towns_member m JOIN towns_alliance a
  ON m.town_id IN (a.first_town_id, a.second_town_id)
WHERE m.role = 'OWNER' AND a.status = 'PENDING';
DELETE FROM towns_alliance WHERE status = 'PENDING';

CREATE TABLE towns_nation (
    id TEXT NOT NULL PRIMARY KEY,
    name TEXT NOT NULL,
    lead TEXT NOT NULL REFERENCES towns_town(id),
    successor TEXT REFERENCES towns_town(id)
);
CREATE UNIQUE INDEX towns_nation_name ON towns_nation(name COLLATE NOCASE);
CREATE TABLE towns_nation_link (
    nation_id TEXT NOT NULL REFERENCES towns_nation(id) ON DELETE CASCADE,
    town_id TEXT NOT NULL REFERENCES towns_town(id) ON DELETE CASCADE,
    joined INTEGER NOT NULL CHECK(joined IN (0,1)),
    PRIMARY KEY(nation_id,town_id)
);
CREATE UNIQUE INDEX towns_nation_single ON towns_nation_link(town_id) WHERE joined = 1;
