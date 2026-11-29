CREATE TABLE "ImageRefreshIntent" (
    "id" TEXT NOT NULL,
    "serviceId" TEXT NOT NULL,
    "sourceRevision" TEXT NOT NULL,
    "sourceCiUrl" TEXT NOT NULL,
    "sourcePipelineNumber" INTEGER NOT NULL,
    "runnerImage" TEXT NOT NULL,
    "catalogV2" BOOLEAN NOT NULL,
    "originalArtifacts" JSONB NOT NULL,
    "targets" TEXT[] NOT NULL,
    "jobNamespace" TEXT,
    "jobName" TEXT,
    "jobUid" TEXT,
    "attestedPodUid" TEXT,
    "attestedPodName" TEXT,
    "scanReport" JSONB,
    "specFingerprint" TEXT,
    "state" TEXT NOT NULL DEFAULT 'requested',
    "requestedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ImageRefreshIntent_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ImageRefreshIntent_state_check" CHECK ("state" IN ('requested', 'bound', 'succeeded', 'failed', 'canceled', 'superseded')),
    CONSTRAINT "ImageRefreshIntent_service_check" CHECK ("serviceId" ~ '^[a-z0-9][a-z0-9-]*$')
);

CREATE UNIQUE INDEX "ImageRefreshIntent_jobUid_key" ON "ImageRefreshIntent"("jobUid");
CREATE INDEX "ImageRefreshIntent_state_idx" ON "ImageRefreshIntent"("state");

ALTER TABLE "Build" ADD COLUMN "imageRefreshIntentId" TEXT;
ALTER TABLE "Build" ADD CONSTRAINT "Build_imageRefreshIntentId_fkey" FOREIGN KEY ("imageRefreshIntentId") REFERENCES "ImageRefreshIntent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Build" DROP CONSTRAINT "Build_source_identity_check";
ALTER TABLE "Build" ADD CONSTRAINT "Build_source_identity_check" CHECK (
  ("sourceKind" = 'ci' AND "ciUrl" IS NOT NULL AND "repositoryId" IS NOT NULL AND "pipelineNumber" IS NOT NULL AND "imageRefreshIntentId" IS NULL)
  OR ("sourceKind" = 'image-refresh' AND "ciUrl" IS NULL AND "repositoryId" IS NOT NULL AND "pipelineNumber" IS NOT NULL AND "registrationSequence" IS NOT NULL AND "imageRefreshIntentId" IS NOT NULL)
  OR ("sourceKind" = 'upstream' AND "ciUrl" IS NULL AND (("repositoryId" IS NULL AND "pipelineNumber" IS NULL) OR ("repositoryId" IS NOT NULL AND "pipelineNumber" IS NOT NULL)) AND "imageRefreshIntentId" IS NULL)
  OR ("sourceKind" IN ('licensed-bundle', 'attested', 'migrated') AND "ciUrl" IS NULL AND "repositoryId" IS NULL AND "pipelineNumber" IS NULL AND "imageRefreshIntentId" IS NULL)
);
