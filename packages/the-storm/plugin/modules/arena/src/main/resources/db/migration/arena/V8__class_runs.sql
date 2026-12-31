-- How many finished runs each player has played as each class, for the class they play most.
CREATE TABLE arena_class_runs (
  player TEXT NOT NULL,
  class TEXT NOT NULL,
  runs INTEGER NOT NULL CHECK (runs > 0),
  last_played_at BIGINT NOT NULL,
  PRIMARY KEY (player, class)
);
