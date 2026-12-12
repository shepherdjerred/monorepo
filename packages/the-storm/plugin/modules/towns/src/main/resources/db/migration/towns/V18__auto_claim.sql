-- Whether members who may claim take a bordering chunk by building in it. On for every holding,
-- including those that already exist; the owner can turn it off with /claim auto off.
ALTER TABLE towns_town
    ADD COLUMN auto_claim INTEGER NOT NULL DEFAULT 1 CHECK (auto_claim IN (0, 1));
