SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';

CREATE TABLE "ExploreAttachmentDeletion" (
    "objectKey" TEXT PRIMARY KEY CHECK ("objectKey" LIKE 'explore/%'),
    "createdAt" TIMESTAMPTZ (3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" BIGINT NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMPTZ (3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "ExploreAttachmentDeletion_nextAttemptAt_objectKey_idx"
ON "ExploreAttachmentDeletion" ("nextAttemptAt", "objectKey");

-- Old producers enqueue before deleting the attachment. Let the legacy
-- worker or the transfer step handle those rows without duplicating effects.
CREATE FUNCTION SCOUT_QUEUE_EXPLORE_ATTACHMENT_DELETION() RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM "SupportJob" AS job
        WHERE job."id" = 'delete:explore:' || OLD."id"
            AND job."objectKey" = OLD."objectKey"
            AND scout_is_explore_delete_job(job)
    ) THEN
        INSERT INTO "ExploreAttachmentDeletion" ("objectKey")
        VALUES (OLD."objectKey")
        ON CONFLICT ("objectKey") DO NOTHING;
    END IF;
    RETURN OLD;
END;
$$;

CREATE TRIGGER scout_queue_explore_attachment_deletion
AFTER DELETE ON "ExploreAttachment"
FOR EACH ROW EXECUTE FUNCTION SCOUT_QUEUE_EXPLORE_ATTACHMENT_DELETION();
