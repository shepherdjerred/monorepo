-- Chest shop owners who turned trade messages off with /shop toggle or /settings.
-- A missing row means trade messages are on.
CREATE TABLE shops_quiet_owner (
    player TEXT PRIMARY KEY NOT NULL
);
