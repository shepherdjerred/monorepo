-- The Engineer track is retired and folded into Mechanic. A player's Engineer
-- level becomes their Mechanic level: a player who owned both keeps the higher
-- level at the earlier of the two positions, so the primary track stays the
-- highest. Positions are then renumbered without gaps, which only ever moves a
-- later track to a cheaper multiplier. SQLite cannot change a CHECK constraint,
-- so tracks_level is rebuilt; tracks_player is untouched.

CREATE TABLE tracks_level_v2 (
    player_id TEXT    NOT NULL REFERENCES tracks_player (player_id) ON DELETE CASCADE,
    track     TEXT    NOT NULL
        CHECK (track IN ('shopkeeper', 'mechanic', 'spellcaster', 'governor')),
    level     INTEGER NOT NULL CHECK (level BETWEEN 1 AND 5),
    position  INTEGER NOT NULL CHECK (position BETWEEN 0 AND 3),
    PRIMARY KEY (player_id, track),
    UNIQUE (player_id, position)
);

INSERT INTO tracks_level_v2 (player_id, track, level, position)
SELECT player_id,
       track,
       level,
       ROW_NUMBER() OVER (PARTITION BY player_id ORDER BY position) - 1
FROM (SELECT player_id,
             CASE track WHEN 'engineer' THEN 'mechanic' ELSE track END AS track,
             MAX(level)    AS level,
             MIN(position) AS position
      FROM tracks_level
      GROUP BY player_id, CASE track WHEN 'engineer' THEN 'mechanic' ELSE track END);

DROP TABLE tracks_level;

ALTER TABLE tracks_level_v2 RENAME TO tracks_level;
