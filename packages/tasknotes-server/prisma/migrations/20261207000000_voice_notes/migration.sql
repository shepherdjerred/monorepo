CREATE TYPE "VoiceNoteStatus" AS ENUM ('Pending', 'Processing', 'Ready', 'Failed');

CREATE TABLE "VoiceNote" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "summary" TEXT NOT NULL DEFAULT '',
    "transcript" TEXT NOT NULL DEFAULT '',
    "rawTranscript" TEXT NOT NULL DEFAULT '',
    "status" "VoiceNoteStatus" NOT NULL DEFAULT 'Processing',
    "errorMessage" TEXT,
    "durationSeconds" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "audioMimeType" TEXT NOT NULL,
    "audioByteSize" INTEGER NOT NULL,
    "audioBytes" BYTEA NOT NULL,
    "sourceDevice" TEXT NOT NULL DEFAULT 'unknown',
    "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "suggestedTasks" JSONB NOT NULL DEFAULT '[]'::jsonb,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "syncSeq" BIGINT NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VoiceNote_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "VoiceNote_userId_syncSeq_idx" ON "VoiceNote"("userId", "syncSeq");
CREATE INDEX "VoiceNote_userId_recordedAt_idx" ON "VoiceNote"("userId", "recordedAt");

ALTER TABLE "VoiceNote"
  ADD CONSTRAINT "VoiceNote_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
