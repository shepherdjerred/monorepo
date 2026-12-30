SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';

CREATE TABLE "MediaSupportReport" (
    "id" TEXT NOT NULL,
    "requesterId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "caseId" TEXT,
    "payload" JSONB NOT NULL,
    "snapshot" JSONB NOT NULL,

    CONSTRAINT "MediaSupportReport_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MediaSupportReport_requesterId_requestId_key"
ON "MediaSupportReport" ("requesterId", "requestId");

ALTER TABLE "MediaSupportReport"
ADD CONSTRAINT "MediaSupportReport_requesterId_fkey"
FOREIGN KEY ("requesterId") REFERENCES "MediaUser" ("id")
ON DELETE CASCADE ON UPDATE CASCADE;
