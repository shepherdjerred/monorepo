SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';

ALTER TABLE "scout_sender_policy"
ADD COLUMN "last_receipt_at" TIMESTAMPTZ (6),
ADD COLUMN "last_failure_notice_at" TIMESTAMPTZ (6);

CREATE TABLE "scout_notifications" (
    "id" UUID NOT NULL,
    "environment" TEXT NOT NULL,
    "requester_id" TEXT NOT NULL,
    "source_key" TEXT NOT NULL,
    "message_id" UUID,
    "kind" TEXT NOT NULL,
    "reason" TEXT,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "attempt_id" UUID,
    "claimed_at" TIMESTAMPTZ (6),
    "created_at" TIMESTAMPTZ (6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "scout_notifications_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "scout_notifications_message_id_fkey"
    FOREIGN KEY ("message_id") REFERENCES "support_messages" ("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "scout_notifications_owner"
    CHECK ("requester_id" ~ '^discord:[0-9]{17,20}$'),
    CONSTRAINT "scout_notifications_kind"
    CHECK (
        ("kind" = 'receipt' AND "message_id" IS NOT null AND "reason" IS null)
        OR (
            "kind" = 'rejection' AND "message_id" IS null
            AND "reason" IS NOT null
            AND "reason" IN (
                'message-too-long', 'invalid-screenshots',
                'rate-limited', 'muted', 'rejected'
            )
        )
    ),
    CONSTRAINT "scout_notifications_state"
    CHECK (
        "state" IN (
            'pending', 'sending', 'sent', 'blocked', 'unknown', 'skipped'
        )
    ),
    CONSTRAINT "scout_notifications_attempt"
    CHECK (
        ("state" = 'pending' AND "attempt_id" IS null AND "claimed_at" IS null)
        OR (
            "state" <> 'pending' AND "attempt_id" IS NOT null
            AND "claimed_at" IS NOT null
        )
    )
);

CREATE UNIQUE INDEX "scout_notifications_source_key_key"
ON "scout_notifications" ("source_key");
CREATE INDEX "scout_notifications_environment_requester_id_idx"
ON "scout_notifications" ("environment", "requester_id");
CREATE INDEX "scout_notifications_environment_state_created_at_idx"
ON "scout_notifications" ("environment", "state", "created_at");
CREATE INDEX "scout_notifications_message_id_idx"
ON "scout_notifications" ("message_id");
