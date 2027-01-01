SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';

CREATE TABLE "support_moderation_checks" (
    "product" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "conversation_id" TEXT NOT NULL,
    "source_key" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "categories" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "model" TEXT,
    "checked_at" TIMESTAMPTZ (6),
    "next_attempt" TIMESTAMPTZ (6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempt" BIGINT NOT NULL DEFAULT 0,
    "lease" UUID,
    CONSTRAINT "support_moderation_checks_pkey"
    PRIMARY KEY (
        "product", "environment", "channel", "conversation_id", "source_key"
    ),
    CONSTRAINT "support_moderation_checks_case_fkey"
    FOREIGN KEY ("product", "environment", "channel", "conversation_id")
    REFERENCES "support_cases" (
        "product", "environment", "channel", "conversation_id"
    )
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "support_moderation_checks_state_next_attempt_idx"
ON "support_moderation_checks" ("state", "next_attempt");
