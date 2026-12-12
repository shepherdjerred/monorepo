CREATE TABLE mobs_fair_kill_progress (
    player TEXT PRIMARY KEY,
    kills INTEGER NOT NULL CHECK (kills >= 0),
    maximum_level INTEGER NOT NULL CHECK (maximum_level >= 0)
);
