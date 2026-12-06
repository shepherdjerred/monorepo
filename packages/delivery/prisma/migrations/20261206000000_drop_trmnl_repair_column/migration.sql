DROP INDEX IF EXISTS "Deployment_one_pending_trmnl_repair";
ALTER TABLE "Deployment" DROP CONSTRAINT IF EXISTS "Deployment_trmnl_repair_source";
ALTER TABLE "Deployment" DROP COLUMN IF EXISTS "repairOfDeploymentId";
