-- Contract step of the Scout v1 pipeline retirement. Nothing reads or writes
-- either table: the ScoutOrchestrationCutover latch lost its last reader in
-- #5683, and #5743 replaced ScoutTemporalWork with direct idempotent Workflow
-- starts. Every hosted image that runs with a database connection contains
-- both removals, and every remaining ScoutTemporalWork row is `completed`.
-- Dropping a table also drops its indexes.
DROP TABLE "ScoutOrchestrationCutover";

DROP TABLE "ScoutTemporalWork";
