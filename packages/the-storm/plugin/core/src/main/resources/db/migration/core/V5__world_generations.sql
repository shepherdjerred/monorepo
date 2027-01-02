-- Which generation of a replaceable world each module last cleared its saved places for, and the
-- id that world had at the last start. Rows stored by world id are only ever cleared for this id.
CREATE TABLE core_world_generation (
  owner TEXT NOT NULL,
  world TEXT NOT NULL,
  generation TEXT NOT NULL,
  world_id TEXT NOT NULL,
  PRIMARY KEY (owner, world)
);
