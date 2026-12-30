SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';

CREATE TABLE "scout_sender_policy" (
    "environment" TEXT NOT NULL,
    "requester_id" TEXT NOT NULL,
    "muted" BOOLEAN NOT NULL DEFAULT FALSE,
    "inbound_at" TIMESTAMPTZ (6)[] NOT NULL DEFAULT '{}',
    "upload_at" TIMESTAMPTZ (6)[] NOT NULL DEFAULT '{}',
    CONSTRAINT "scout_sender_policy_pkey"
    PRIMARY KEY ("environment", "requester_id")
);

ALTER TABLE "support_cases"
ADD COLUMN "scout_read_sequence" BIGINT NOT NULL DEFAULT 0;

ALTER TABLE "support_messages"
ADD COLUMN "scout_details" JSONB;
