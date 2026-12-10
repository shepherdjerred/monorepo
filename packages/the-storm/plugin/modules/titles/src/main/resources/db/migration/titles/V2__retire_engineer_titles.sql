-- The Engineer track is retired and its levels became Mechanic levels, so an
-- equipped Engineer track title becomes the Mechanic title of the same tier.
-- Both tracks award titles at tiers 1, 3 and 5.
UPDATE titles_equipped
SET title_id = 'mechanic_' || substr(title_id, length('engineer_') + 1)
WHERE title_id IN ('engineer_1', 'engineer_3', 'engineer_5');
