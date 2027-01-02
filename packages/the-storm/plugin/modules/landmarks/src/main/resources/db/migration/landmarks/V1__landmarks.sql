-- Every table names the world by its unique id, so a new Skylands starts with nothing remembered.
CREATE TABLE landmark_rests (
  world TEXT NOT NULL,
  site TEXT NOT NULL,
  ready_at BIGINT NOT NULL,
  PRIMARY KEY (world, site)
);

-- owed_first and owed_again count rewards that were earned and not yet taken out of the vault.
CREATE TABLE landmark_wins (
  world TEXT NOT NULL,
  site TEXT NOT NULL,
  player TEXT NOT NULL,
  wins INTEGER NOT NULL,
  owed_first INTEGER NOT NULL,
  owed_again INTEGER NOT NULL,
  PRIMARY KEY (world, site, player)
);

CREATE TABLE landmark_opened (
  world TEXT NOT NULL,
  container TEXT NOT NULL,
  player TEXT NOT NULL,
  opened_at BIGINT NOT NULL,
  PRIMARY KEY (world, container, player)
);
