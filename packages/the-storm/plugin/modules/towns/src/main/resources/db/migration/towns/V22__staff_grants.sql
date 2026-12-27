-- Chunks staff have added to a holding's claim limit, and the earliest a camp may lapse.
ALTER TABLE towns_town
    ADD COLUMN bonus_chunks INTEGER NOT NULL DEFAULT 0 CHECK (bonus_chunks >= 0);
ALTER TABLE towns_town ADD COLUMN kept_until_at BIGINT;
