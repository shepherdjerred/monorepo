-- CreateTable
CREATE TABLE "ArtifactState" (
    "artifactId" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "versionId" TEXT,
    "updatedById" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedAt" TIMESTAMP(3),
    "submittedRev" INTEGER,
    "submissionThreadId" TEXT,

    CONSTRAINT "ArtifactState_pkey" PRIMARY KEY ("artifactId"),
    CONSTRAINT "ArtifactState_revision_check" CHECK ("revision" >= 1),
    CONSTRAINT "ArtifactState_data_object_check" CHECK (jsonb_typeof("data") = 'object')
);

-- AddForeignKey
ALTER TABLE "ArtifactState" ADD CONSTRAINT "ArtifactState_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "Artifact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactState" ADD CONSTRAINT "ArtifactState_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "Version"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArtifactState" ADD CONSTRAINT "ArtifactState_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "Actor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
