-- Spawn Town departure tracking. A row exists once the server has observed the
-- player while tracking departures; left_spawn_ms is set once, the first time
-- they are seen in survival play outside Spawn Town.

CREATE TABLE stats_player_journey (
  player_uuid TEXT PRIMARY KEY NOT NULL,
  tracked_since_ms BIGINT NOT NULL,
  left_spawn_ms BIGINT
);
