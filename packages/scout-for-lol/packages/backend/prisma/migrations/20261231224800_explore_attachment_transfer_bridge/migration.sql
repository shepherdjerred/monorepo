SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';

-- Keep legacy deletion compatibility under the database lifecycle. The
-- activity's call can stay stable when a later migration retires SupportJob.
CREATE FUNCTION SCOUT_TRANSFER_EXPLORE_ATTACHMENT_DELETIONS(
    run_at TIMESTAMPTZ,
    maximum_jobs INTEGER
)
RETURNS VOID
LANGUAGE SQL
AS $$
    WITH claimed AS (
        SELECT job."id", job."objectKey", job."createdAt"
        FROM "SupportJob" AS job
        WHERE scout_is_explore_delete_job(job)
            AND (
                job."status" IN ('QUEUED', 'FAILED')
                OR (job."status" = 'SENDING' AND job."updatedAt" < run_at - INTERVAL '5 minutes')
            )
        ORDER BY job."createdAt", job."id"
        LIMIT maximum_jobs
        FOR UPDATE OF job SKIP LOCKED
    ), queued AS (
        INSERT INTO "ExploreAttachmentDeletion" ("objectKey", "createdAt", "nextAttemptAt")
        SELECT claimed."objectKey", claimed."createdAt", run_at
        FROM claimed
        ON CONFLICT ("objectKey") DO NOTHING
    )
    UPDATE "SupportJob" AS job
    SET "status" = 'SKIPPED', "errorCode" = 'explore-outbox-transfer', "updatedAt" = run_at
    FROM claimed
    WHERE job."id" = claimed."id";
$$;
