-- Which generation of a replaceable world each module last cleared its saved places for.
CREATE TABLE core_world_generation (
  owner TEXT NOT NULL,
  world TEXT NOT NULL,
  generation TEXT NOT NULL,
  PRIMARY KEY (owner, world)
);
