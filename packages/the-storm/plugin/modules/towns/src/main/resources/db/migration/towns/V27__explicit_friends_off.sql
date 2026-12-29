-- Legacy claims recorded enabled flags only. Missing settings inherit their current town policy.
ALTER TABLE towns_claim ADD COLUMN friends_off INTEGER NOT NULL DEFAULT 0 CHECK(friends_off IN (0,1));
