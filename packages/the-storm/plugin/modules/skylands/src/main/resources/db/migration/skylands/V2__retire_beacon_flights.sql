-- The beacons and the module that launched players from them are gone, and nothing else reads
-- these tables. They exist only where that module has run.
DROP TABLE IF EXISTS skytravel_flights;
DROP TABLE IF EXISTS flyway_skytravel_history;
