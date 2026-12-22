-- Wave 5.3: Sensible Notifications
-- Expand NotificationPreference with sensible non-breaking defaults and add
-- in-app rendering/read metadata columns to NotificationDelivery.

ALTER TABLE "NotificationPreference"
  ADD COLUMN "inAppEnabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "subtitlesReady" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "issues" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "requestStalled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "newRequests" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "NotificationDelivery"
  ADD COLUMN "readAt" TIMESTAMP(3),
  ADD COLUMN "title" TEXT,
  ADD COLUMN "body" TEXT,
  ADD COLUMN "href" TEXT;

CREATE INDEX "NotificationDelivery_userId_channel_readAt_createdAt_idx"
  ON "NotificationDelivery"("userId", "channel", "readAt", "createdAt");
