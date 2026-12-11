-- Friends of a plot's owner may build there unless the owner opts out with
-- /creative friends off. Friendship itself is never stored as a role.

ALTER TABLE creative_claims ADD COLUMN friends_trusted BOOLEAN NOT NULL DEFAULT 1;
