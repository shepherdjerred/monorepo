ALTER TABLE "VersionSet" ADD COLUMN "triggerBuildId" TEXT;
ALTER TABLE "VersionSet" ADD CONSTRAINT "VersionSet_triggerBuildId_fkey"
  FOREIGN KEY ("triggerBuildId") REFERENCES "Build"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "VersionSet_serviceId_triggerBuildId_key" ON "VersionSet"("serviceId", "triggerBuildId");
ALTER TABLE "VersionSet" DROP CONSTRAINT "VersionSet_automatic_origin_check";
ALTER TABLE "VersionSet" ADD CONSTRAINT "VersionSet_automatic_origin_check" CHECK (
  ("automatic" AND num_nonnulls("qualifiedBuildId", "triggerDeploymentId", "triggerBuildId") = 1)
  OR (NOT "automatic" AND num_nonnulls("qualifiedBuildId", "triggerDeploymentId", "triggerBuildId") = 0)
);
CREATE TABLE "QualifiedReferenceRecompose" (
  "sourceBuildId" TEXT NOT NULL,
  "targetServiceId" TEXT NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'pending',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "QualifiedReferenceRecompose_pkey" PRIMARY KEY ("sourceBuildId", "targetServiceId"),
  CONSTRAINT "QualifiedReferenceRecompose_state_check" CHECK ("state" IN ('pending', 'done')),
  CONSTRAINT "QualifiedReferenceRecompose_sourceBuildId_fkey" FOREIGN KEY ("sourceBuildId") REFERENCES "Build"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "QualifiedReferenceRecompose_state_updatedAt_idx" ON "QualifiedReferenceRecompose"("state", "updatedAt");
