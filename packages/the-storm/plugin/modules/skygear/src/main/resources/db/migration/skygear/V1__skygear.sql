CREATE TABLE skygear_players (
  player TEXT PRIMARY KEY NOT NULL,
  gifted INTEGER NOT NULL CHECK (gifted IN (0, 1)),
  charm_ready_at BIGINT NOT NULL
);
