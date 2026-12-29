-- Allow observing /downloads storage capacity alongside /data/movies and /data/tv.
ALTER TABLE "MediaCapacityObservation"
  DROP CONSTRAINT IF EXISTS "MediaCapacityObservation_role",
  ADD CONSTRAINT "MediaCapacityObservation_role" CHECK ("role" IN ('movies', 'tv', 'downloads'));
