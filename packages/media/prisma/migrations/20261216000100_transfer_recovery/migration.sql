CREATE TABLE "TransferRecovery" (
  "attemptId" TEXT PRIMARY KEY REFERENCES "AcquisitionAttempt" ("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  "infoHash" TEXT NOT NULL,
  "health" JSONB NOT NULL,
  "searchOperationId" TEXT,
  "nextSearchAt" TIMESTAMP(3),
  "successorId" TEXT,
  "retiredAt" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "TransferRecovery_searchOperationId_key" ON "TransferRecovery" ("searchOperationId");
CREATE UNIQUE INDEX "TransferRecovery_successorId_key" ON "TransferRecovery" ("successorId");
