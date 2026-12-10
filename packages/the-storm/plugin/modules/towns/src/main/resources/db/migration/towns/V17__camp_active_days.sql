-- Distinct UTC calendar days on which a camp member was seen, which sets how long the camp is
-- kept after its last visit. Towns keep no activity clock and stay at 0.
ALTER TABLE towns_town
    ADD COLUMN active_days INTEGER NOT NULL DEFAULT 0 CHECK (active_days >= 0);

-- Existing camps count one active day, so they get the first protection step from their last
-- visit. A camp nobody has visited for longer than that lapses at the first sweep after release.
UPDATE towns_town SET active_days = 1 WHERE kind = 'CAMP';
