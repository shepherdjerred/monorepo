-- Players who turned teleport requests to them off with /tptoggle or /settings.
-- A missing row means requests are on.
CREATE TABLE essentials_tpa_declining (
    player TEXT PRIMARY KEY NOT NULL
);
