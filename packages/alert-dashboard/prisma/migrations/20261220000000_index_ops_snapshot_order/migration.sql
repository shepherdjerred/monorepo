BEGIN TRANSACTION;

CREATE INDEX "OpsSnapshot_generatedAtNs_id_idx" ON "OpsSnapshot"("generatedAtNs", "id");
DROP INDEX "OpsSnapshot_generatedAtNs_idx";

COMMIT;
