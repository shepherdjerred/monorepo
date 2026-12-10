-- A player who drops the Travel Compass puts it away without losing trips.
-- /travelcompass clears the flag and gives the compass back.
ALTER TABLE qol_player ADD COLUMN starter_compass_stowed INTEGER NOT NULL DEFAULT 0
    CHECK (starter_compass_stowed IN (0, 1));
