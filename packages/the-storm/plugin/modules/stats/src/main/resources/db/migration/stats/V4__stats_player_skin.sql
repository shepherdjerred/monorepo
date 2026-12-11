-- Last known Mojang skin texture hash per player, so offline snapshots keep the
-- real skin head. texture_hash is NULL when no custom skin is known. A lookup
-- against the Mojang session server for past players is remembered in
-- skin_lookup_attempted_ms so unresolvable players are retried at a bounded rate.

CREATE TABLE stats_player_skin (
  player_uuid TEXT PRIMARY KEY NOT NULL,
  texture_hash TEXT,
  skin_lookup_attempted_ms BIGINT
);
