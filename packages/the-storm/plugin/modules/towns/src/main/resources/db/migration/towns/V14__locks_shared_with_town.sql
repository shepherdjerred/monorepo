-- Locks now open for their owner's town or camp mates by default (open only,
-- never break). This reverses V3's choice to store new locks as private:
-- every ordinary lock is shared once, so locks made since V3 open for mates as
-- the owner's new locks do. Owners keep one private with /lock share off.
-- Restored historical locks have a towns_lock_restoration row and keep their
-- recorded permissions.
UPDATE towns_lock
SET shared_with_town = 1
WHERE shared_with_town = 0
  AND NOT EXISTS (
      SELECT 1 FROM towns_lock_restoration
      WHERE towns_lock_restoration.lock_id = towns_lock.id
  );
