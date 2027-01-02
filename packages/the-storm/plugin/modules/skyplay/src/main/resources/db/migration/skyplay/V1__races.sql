-- What a racer carried before the race, until saved player data proves they have it back.
CREATE TABLE skyplay_snapshots (
  player TEXT PRIMARY KEY NOT NULL,
  scope TEXT NOT NULL,
  world TEXT NOT NULL,
  x DOUBLE NOT NULL,
  y DOUBLE NOT NULL,
  z DOUBLE NOT NULL,
  yaw DOUBLE NOT NULL,
  pitch DOUBLE NOT NULL,
  health DOUBLE NOT NULL,
  food INTEGER NOT NULL,
  saturation DOUBLE NOT NULL,
  exhaustion DOUBLE NOT NULL,
  game_mode TEXT NOT NULL,
  allow_flight BOOLEAN NOT NULL,
  flying BOOLEAN NOT NULL,
  fly_speed REAL NOT NULL,
  maximum_no_damage_ticks INTEGER NOT NULL,
  vitals_version INTEGER NOT NULL,
  level INTEGER NOT NULL,
  progress DOUBLE NOT NULL,
  total_experience INTEGER NOT NULL,
  inventory BLOB NOT NULL,
  taken_at BIGINT NOT NULL,
  restored_at BIGINT
);

CREATE TABLE skyplay_snapshot_effects (
  player TEXT NOT NULL REFERENCES skyplay_snapshots (player) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  effect TEXT NOT NULL,
  amplifier INTEGER NOT NULL,
  duration INTEGER NOT NULL,
  ambient BOOLEAN NOT NULL,
  particles BOOLEAN NOT NULL,
  icon BOOLEAN NOT NULL,
  PRIMARY KEY (player, position)
);

-- Each player's fastest race on each course.
CREATE TABLE skyplay_best_times (
  player TEXT NOT NULL,
  course TEXT NOT NULL,
  millis BIGINT NOT NULL CHECK (millis > 0),
  flown_at BIGINT NOT NULL,
  PRIMARY KEY (player, course)
);

CREATE INDEX skyplay_best_times_rank ON skyplay_best_times (course, millis, flown_at);
