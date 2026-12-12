-- Legacy players welcomed back (chat and a letter), once each. welcomed_at is
-- epoch milliseconds. /reset deletes the row, so a reset account is welcomed again.
CREATE TABLE returning_welcomed (
    player_id TEXT NOT NULL PRIMARY KEY,
    welcomed_at BIGINT NOT NULL
);
