-- Collapse FeedbackReply into Feedback + SupportJob.feedbackId, and drop dead
-- columns on Feedback, SupportConversation, and GuildInstall.

ALTER TABLE "Feedback"
  ADD COLUMN IF NOT EXISTS "deliveryStatus" "FeedbackReplyStatus",
  ADD COLUMN IF NOT EXISTS "deliveryCompletedAt" TIMESTAMP(3);

ALTER TABLE "SupportJob"
  ADD COLUMN IF NOT EXISTS "feedbackId" INTEGER;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = current_schema()
      AND table_name = 'FeedbackReply'
  ) THEN
    UPDATE "Feedback" f
    SET
      "deliveryStatus" = COALESCE(f."deliveryStatus", fr."status"),
      "deliveryCompletedAt" = COALESCE(f."deliveryCompletedAt", fr."completedAt"),
      "submissionId" = COALESCE(
        f."submissionId",
        CASE
          WHEN NOT EXISTS (
            SELECT 1
            FROM "Feedback" existing
            WHERE existing."submissionId" = fr."id"
          ) THEN fr."id"
          ELSE NULL
        END
      )
    FROM (
      SELECT DISTINCT ON ("feedbackId")
        "id",
        "feedbackId",
        "status",
        "completedAt"
      FROM "FeedbackReply"
      ORDER BY "feedbackId", "createdAt" DESC, "id" DESC
    ) fr
    WHERE f."id" = fr."feedbackId";

    IF EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'SupportJob'
        AND column_name = 'replyId'
    ) THEN
      UPDATE "SupportJob" j
      SET "feedbackId" = fr."feedbackId"
      FROM "FeedbackReply" fr
      WHERE j."replyId" = fr."id"
        AND j."feedbackId" IS NULL;
    END IF;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "SupportJob_feedbackId_idx" ON "SupportJob"("feedbackId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = current_schema()
      AND t.relname = 'SupportJob'
      AND c.conname = 'SupportJob_feedbackId_fkey'
  ) THEN
    ALTER TABLE "SupportJob"
      ADD CONSTRAINT "SupportJob_feedbackId_fkey"
      FOREIGN KEY ("feedbackId") REFERENCES "Feedback"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

ALTER TABLE "SupportJob"
  DROP COLUMN IF EXISTS "replyId";

DROP TABLE IF EXISTS "FeedbackReply";

ALTER TABLE "Feedback"
  DROP COLUMN IF EXISTS "attachments";

ALTER TABLE "SupportConversation"
  DROP COLUMN IF EXISTS "lastAlertAt",
  DROP COLUMN IF EXISTS "lastReceiptAt",
  DROP COLUMN IF EXISTS "operatorReadAt";

ALTER TABLE IF EXISTS "GuildInstall"
  DROP COLUMN IF EXISTS "outreach3dSentAt",
  DROP COLUMN IF EXISTS "outreach14dSentAt",
  DROP COLUMN IF EXISTS "outreach30dSentAt",
  DROP COLUMN IF EXISTS "emailNudgeSentAt";
