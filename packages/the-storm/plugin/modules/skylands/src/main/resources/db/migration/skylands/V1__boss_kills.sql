-- The bosses each player has helped defeat, which is what entering Skylands asks for.
-- credited_at is epoch milliseconds: when the server learned of it, which for a kill made before
-- this table existed is the player's next join.
CREATE TABLE skylands_boss_kills (
    player_id TEXT NOT NULL,
    boss TEXT NOT NULL,
    credited_at BIGINT NOT NULL,
    PRIMARY KEY (player_id, boss)
);
