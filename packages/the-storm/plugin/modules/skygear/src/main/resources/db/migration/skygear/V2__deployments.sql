-- A bridge or vent, keyed by the serial number on its item, so one item is never in two places.
-- STANDING: in the world. OWED: rolled up, and its item not yet back in the owner's inventory.
CREATE TABLE skygear_deployments (
  id TEXT PRIMARY KEY NOT NULL,
  owner TEXT NOT NULL,
  kind TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('STANDING', 'OWED')),
  world TEXT NOT NULL,
  world_id TEXT NOT NULL,
  pieces TEXT NOT NULL
);
