CREATE TABLE advancements_player_facts (
  player_id TEXT NOT NULL,
  fact TEXT NOT NULL,
  PRIMARY KEY (player_id, fact)
);
