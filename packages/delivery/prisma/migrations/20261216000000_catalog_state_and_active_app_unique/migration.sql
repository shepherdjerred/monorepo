-- CreateTable
CREATE TABLE "CatalogState" (
    "id" TEXT NOT NULL DEFAULT 'main',
    "lastReconciledPipelineNumber" INTEGER NOT NULL,
    "lastReconciledCommitSha" TEXT NOT NULL,
    "lastCatalogRevision" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CatalogState_pkey" PRIMARY KEY ("id")
);

-- Scope Environment.application uniqueness to active environments so retired or
-- removed environments never block re-registering an Argo Application name (INC-119).
DROP INDEX "Environment_application_key";
CREATE INDEX "Environment_application_idx" ON "Environment"("application");
CREATE UNIQUE INDEX "Environment_active_application_key"
  ON "Environment"("application")
  WHERE "lifecycle" = 'active' AND "application" IS NOT NULL;
