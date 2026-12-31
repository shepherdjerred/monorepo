SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';

CREATE TABLE "scout_attachments" (
    "environment" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "requester_id" TEXT NOT NULL,
    "object_key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "size" BIGINT NOT NULL,
    "digest" TEXT,
    "state" TEXT NOT NULL,
    "message_id" UUID,
    "expires_at" TIMESTAMPTZ (6),
    CONSTRAINT "scout_attachments_pkey" PRIMARY KEY ("environment", "id"),
    CONSTRAINT "scout_attachments_message_id_fkey"
    FOREIGN KEY ("message_id") REFERENCES "support_messages" ("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "scout_attachments_valid_state"
    CHECK ("state" IN ('PENDING', 'STORED', 'FAILED')),
    CONSTRAINT "scout_attachments_valid_owner"
    CHECK ("requester_id" ~ '^discord:[0-9]{17,20}$'),
    CONSTRAINT "scout_attachments_draft_expiry"
    CHECK (("expires_at" IS NULL) <> ("message_id" IS NULL))
);

CREATE UNIQUE INDEX "scout_attachments_environment_object_key_key"
ON "scout_attachments" ("environment", "object_key");
CREATE INDEX "scout_attachments_environment_requester_id_message_id_idx"
ON "scout_attachments" ("environment", "requester_id", "message_id");
CREATE INDEX "scout_attachments_environment_expires_at_idx"
ON "scout_attachments" ("environment", "expires_at");
CREATE INDEX "scout_attachments_message_id_idx"
ON "scout_attachments" ("message_id");

CREATE TABLE "scout_attachment_jobs" (
    "environment" TEXT NOT NULL,
    "object_key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "requester_id" TEXT NOT NULL,
    "attachment_id" TEXT,
    "source_url" TEXT,
    "available_at" TIMESTAMPTZ (6) DEFAULT CURRENT_TIMESTAMP,
    "attempt_id" UUID,
    "attempts" BIGINT NOT NULL DEFAULT 0,
    CONSTRAINT "scout_attachment_jobs_pkey"
    PRIMARY KEY ("environment", "object_key", "kind"),
    CONSTRAINT "scout_attachment_jobs_valid_task"
    CHECK (
        (
            "kind" = 'archive' AND "attachment_id" IS NOT NULL
            AND "source_url" IS NOT NULL
        )
        OR (
            "kind" = 'delete' AND "attachment_id" IS NULL
            AND "source_url" IS NULL
        )
    )
);

CREATE INDEX "scout_attachment_jobs_environment_available_at_idx"
ON "scout_attachment_jobs" ("environment", "available_at");

CREATE TABLE "scout_deleted_attachments" (
    "environment" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    CONSTRAINT "scout_deleted_attachments_pkey"
    PRIMARY KEY ("environment", "id")
);

CREATE FUNCTION SCOUT_QUEUE_ATTACHMENT_CLEANUP()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    INSERT INTO scout_deleted_attachments (environment, id)
    VALUES (OLD.environment, OLD.id)
    ON CONFLICT (environment, id) DO NOTHING;

    DELETE FROM scout_attachment_jobs
    WHERE environment = OLD.environment AND object_key = OLD.object_key AND kind = 'archive';

    INSERT INTO scout_attachment_jobs (environment, object_key, kind, requester_id)
    VALUES (OLD.environment, OLD.object_key, 'delete', OLD.requester_id)
    ON CONFLICT (environment, object_key, kind) DO NOTHING;
    RETURN OLD;
END;
$$;

CREATE TRIGGER scout_attachment_cleanup
AFTER DELETE ON scout_attachments
FOR EACH ROW EXECUTE FUNCTION SCOUT_QUEUE_ATTACHMENT_CLEANUP();
