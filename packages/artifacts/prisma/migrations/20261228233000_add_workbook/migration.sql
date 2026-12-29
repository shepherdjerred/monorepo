ALTER TYPE "ArtifactKind" ADD VALUE 'workbook';

CREATE TABLE "WorkbookInputRequest" (
  "id" TEXT NOT NULL,
  "artifactId" TEXT NOT NULL,
  "range" JSONB NOT NULL,
  "prompt" TEXT NOT NULL,
  "baseRevision" INTEGER NOT NULL,
  "savedRevision" INTEGER NOT NULL,
  "submittedRevision" INTEGER,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WorkbookInputRequest_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "WorkbookInputRequest_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "Artifact"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "WorkbookInputRequest_revisions_check" CHECK (
    "baseRevision" > 0 AND "savedRevision" >= "baseRevision"
    AND ("submittedRevision" IS NULL OR "submittedRevision" = "savedRevision")
  )
);

CREATE INDEX "WorkbookInputRequest_artifactId_createdAt_idx" ON "WorkbookInputRequest"("artifactId", "createdAt");

CREATE TABLE "WorkbookSnapshot" (
  "versionId" TEXT NOT NULL,
  "document" JSONB NOT NULL,
  CONSTRAINT "WorkbookSnapshot_pkey" PRIMARY KEY ("versionId"),
  CONSTRAINT "WorkbookSnapshot_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "Version"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
