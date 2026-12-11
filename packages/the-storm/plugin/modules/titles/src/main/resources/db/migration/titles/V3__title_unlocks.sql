-- When each player first held each title. unlocked_at is epoch milliseconds.
-- A backfilled row was found already held when it was first checked (restored
-- progress, or a title earned before unlocks were recorded), so the real
-- unlock happened at or before unlocked_at.
CREATE TABLE titles_unlocks (
    player_id TEXT NOT NULL,
    title_id TEXT NOT NULL,
    unlocked_at BIGINT NOT NULL,
    backfilled BOOLEAN NOT NULL,
    PRIMARY KEY (player_id, title_id)
);
