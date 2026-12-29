-- Missing rows inherit Standard, including towns chartered before these settings existed.
-- Existing claim settings, lock ownership and guest grants are deliberately untouched.
CREATE TABLE towns_charter (
  town_id TEXT NOT NULL REFERENCES towns_town(id) ON DELETE CASCADE,
  rule TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
  PRIMARY KEY(town_id, rule)
);

CREATE TABLE towns_land_zone (
  world TEXT NOT NULL,
  chunk_x INTEGER NOT NULL,
  chunk_z INTEGER NOT NULL,
  zone TEXT NOT NULL CHECK (zone IN ('RESERVED','LOT')),
  PRIMARY KEY(world, chunk_x, chunk_z),
  FOREIGN KEY (world, chunk_x, chunk_z) REFERENCES towns_claim(world, chunk_x, chunk_z) ON DELETE CASCADE
);
