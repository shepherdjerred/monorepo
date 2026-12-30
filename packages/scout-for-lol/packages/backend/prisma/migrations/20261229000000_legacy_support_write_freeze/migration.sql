BEGIN;

CREATE TABLE "ScoutLegacySupportWriteGate" (
    "id" INTEGER PRIMARY KEY CHECK ("id" = 1),
    "frozen" BOOLEAN NOT NULL DEFAULT FALSE
);
INSERT INTO "ScoutLegacySupportWriteGate" ("id") VALUES (1);

CREATE FUNCTION scout_require_legacy_support_writes_open() RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
    frozen BOOLEAN;
BEGIN
    -- Held through commit, including writes made by pre-cutover binaries.
    SELECT gate."frozen" INTO STRICT frozen
    FROM "ScoutLegacySupportWriteGate" AS gate
    WHERE gate."id" = 1
    FOR SHARE;

    IF frozen THEN
        RAISE EXCEPTION 'Legacy Scout support writes are frozen'
            USING ERRCODE = '55000';
    END IF;
END;
$$;

-- Explore removes its images using this outbox, but its rows and objects are
-- outside the legacy support inventory. Classify by the namespace on both
-- the outbox ID and the target key, and require a detached deletion.
CREATE FUNCTION scout_is_explore_delete_job(job "SupportJob") RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE
AS $$
    SELECT COALESCE(
        job."kind" = 'DELETE_OBJECT'
        AND job."id" LIKE 'delete:explore:%'
        AND job."objectKey" LIKE 'explore/%'
        AND job."conversationId" IS NULL
        AND job."attachmentId" IS NULL
        AND job."feedbackId" IS NULL,
        FALSE
    );
$$;

CREATE FUNCTION scout_guard_legacy_support_statement() RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM scout_require_legacy_support_writes_open();
    RETURN NULL;
END;
$$;

CREATE FUNCTION scout_guard_shared_support_job() RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP <> 'INSERT' AND NOT scout_is_explore_delete_job(OLD) THEN
        PERFORM scout_require_legacy_support_writes_open();
    ELSIF TG_OP <> 'DELETE' AND NOT scout_is_explore_delete_job(NEW) THEN
        PERFORM scout_require_legacy_support_writes_open();
    END IF;

    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$;

-- Statement guards include direct SQL, Prisma writes and foreign-key cascades.
CREATE TRIGGER scout_legacy_support_write_guard
BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON "Feedback"
FOR EACH STATEMENT EXECUTE FUNCTION scout_guard_legacy_support_statement();
CREATE TRIGGER scout_legacy_support_write_guard
BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON "SupportConversation"
FOR EACH STATEMENT EXECUTE FUNCTION scout_guard_legacy_support_statement();
CREATE TRIGGER scout_legacy_support_write_guard
BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON "SupportAttachment"
FOR EACH STATEMENT EXECUTE FUNCTION scout_guard_legacy_support_statement();
CREATE TRIGGER scout_legacy_support_write_guard
BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON "SupportSenderThrottle"
FOR EACH STATEMENT EXECUTE FUNCTION scout_guard_legacy_support_statement();
CREATE TRIGGER scout_legacy_support_write_guard
BEFORE INSERT OR UPDATE OR DELETE ON "SupportJob"
FOR EACH ROW EXECUTE FUNCTION scout_guard_shared_support_job();
CREATE TRIGGER scout_legacy_support_truncate_guard
BEFORE TRUNCATE ON "SupportJob"
FOR EACH STATEMENT EXECUTE FUNCTION scout_guard_legacy_support_statement();

CREATE FUNCTION scout_set_legacy_support_write_freeze(desired BOOLEAN)
RETURNS BOOLEAN
LANGUAGE plpgsql STRICT
AS $$
DECLARE
    current_frozen BOOLEAN;
    pending_jobs BIGINT;
    pending_replies BIGINT;
    pending_attachments BIGINT;
BEGIN
    -- Every pending-count query must see transactions that committed while
    -- the exclusive lock was waiting for their shared locks.
    IF desired AND current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'Freeze requires READ COMMITTED'
            USING ERRCODE = '55000';
    END IF;

    SELECT gate."frozen" INTO STRICT current_frozen
    FROM "ScoutLegacySupportWriteGate" AS gate
    WHERE gate."id" = 1
    FOR UPDATE;

    IF current_frozen = desired THEN
        RETURN current_frozen;
    END IF;

    IF desired THEN
        SELECT count(*) INTO pending_jobs
        FROM "SupportJob" AS job
        WHERE NOT scout_is_explore_delete_job(job)
            AND (
                job."status" IN ('QUEUED', 'SENDING')
                OR (job."kind" = 'DELETE_OBJECT' AND job."status" <> 'SENT')
            );

        SELECT count(*) INTO pending_replies
        FROM "Feedback" AS feedback
        WHERE feedback."deliveryStatus" IN ('QUEUED', 'SENDING');

        SELECT count(*) INTO pending_attachments
        FROM "SupportAttachment" AS attachment
        WHERE attachment."status" = 'PENDING'
            OR attachment."feedbackId" IS NULL;

        IF pending_jobs > 0 OR pending_replies > 0 OR pending_attachments > 0 THEN
            RAISE EXCEPTION 'Legacy Scout support work has not drained'
                USING ERRCODE = '55000', DETAIL = format(
                    'Pending jobs: %s. Pending replies: %s. Pending or unattached screenshots: %s.',
                    pending_jobs, pending_replies, pending_attachments
                );
        END IF;
    END IF;

    UPDATE "ScoutLegacySupportWriteGate" SET "frozen" = desired WHERE "id" = 1;
    RETURN desired;
END;
$$;

COMMIT;
