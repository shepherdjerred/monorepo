-- Titles a player was given (quest rewards and seasonal event titles), kept for
-- good. One row per player and title keeps repeated grants idempotent.
CREATE TABLE titles_granted (
    player_id  TEXT   NOT NULL,
    title_id   TEXT   NOT NULL,
    note       TEXT   NOT NULL CHECK (length(note) > 0),
    granted_at BIGINT NOT NULL,
    PRIMARY KEY (player_id, title_id)
);
