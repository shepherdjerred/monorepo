-- Wave 5.2: Built-in "Report an Issue" workflow with append-only audit trail
-- and transactional diagnostic snapshot JSON.

-- CreateTable
CREATE TABLE "MediaIssue" (
    "id" TEXT NOT NULL,
    "mediaId" TEXT NOT NULL,
    "reporterUserId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'open',
    "seasonNumber" INTEGER,
    "episodeNumber" INTEGER,
    "description" TEXT NOT NULL,
    "ownerNote" TEXT,
    "resolutionSummary" TEXT,
    "snapshot" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "MediaIssue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MediaIssueEvent" (
    "id" TEXT NOT NULL,
    "issueId" TEXT NOT NULL,
    "actorUserId" TEXT,
    "kind" TEXT NOT NULL,
    "fromState" TEXT,
    "toState" TEXT,
    "note" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MediaIssueEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MediaIssue_mediaId_state_idx" ON "MediaIssue"("mediaId", "state");

-- CreateIndex
CREATE INDEX "MediaIssue_reporterUserId_createdAt_idx" ON "MediaIssue"("reporterUserId", "createdAt");

-- CreateIndex
CREATE INDEX "MediaIssue_state_createdAt_idx" ON "MediaIssue"("state", "createdAt");

-- CreateIndex
CREATE INDEX "MediaIssueEvent_issueId_createdAt_idx" ON "MediaIssueEvent"("issueId", "createdAt");

-- AddForeignKey
ALTER TABLE "MediaIssue" ADD CONSTRAINT "MediaIssue_mediaId_fkey" FOREIGN KEY ("mediaId") REFERENCES "MediaItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MediaIssue" ADD CONSTRAINT "MediaIssue_reporterUserId_fkey" FOREIGN KEY ("reporterUserId") REFERENCES "MediaUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MediaIssueEvent" ADD CONSTRAINT "MediaIssueEvent_issueId_fkey" FOREIGN KEY ("issueId") REFERENCES "MediaIssue"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MediaIssueEvent" ADD CONSTRAINT "MediaIssueEvent_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "MediaUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;
