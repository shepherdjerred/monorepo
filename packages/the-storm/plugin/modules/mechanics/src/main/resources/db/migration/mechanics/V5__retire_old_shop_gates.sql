-- The two gates in Setery10's old Spawn shop left with the building. Their
-- records would still stop a renter from building on that part of the plot.
DELETE FROM mechanics_stargate_gate
WHERE id IN (
    '1f1e1dff-e4a6-3261-bf92-a0a3df2d5485',
    'c1d08dfd-0b12-30bc-8860-502aa3a863b1'
);
