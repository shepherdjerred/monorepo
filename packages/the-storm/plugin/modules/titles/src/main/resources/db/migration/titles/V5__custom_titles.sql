-- A legacy player's own wording for the OG title, validated by CustomTitleText
-- (1-16 characters of letters, numbers, single spaces and ' & ! ? . -) and
-- always rendered as plain text. set_at is epoch milliseconds.
CREATE TABLE titles_custom (
    player_id TEXT NOT NULL PRIMARY KEY,
    text TEXT NOT NULL,
    set_at BIGINT NOT NULL
);
