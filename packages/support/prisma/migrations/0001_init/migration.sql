-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "support_cases" (
    "number" SERIAL NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "product" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "conversation_id" TEXT NOT NULL,
    "requester_id" TEXT,
    "requester" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "context" JSONB NOT NULL,
    "kind" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "priority" TEXT NOT NULL DEFAULT 'normal',
    "owner" TEXT,
    "tracker_id" TEXT,
    "suggested_tracker_id" TEXT,
    "due_at" TIMESTAMPTZ (6),
    "last_inbound_revision" INTEGER NOT NULL DEFAULT 1,
    "delivery_problem" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ (6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ (6) NOT NULL,

    CONSTRAINT "support_cases_pkey" PRIMARY KEY ("number")
);

-- CreateTable
CREATE TABLE "support_messages" (
    "id" UUID NOT NULL,
    "case_number" INTEGER NOT NULL,
    "sequence" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "author" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ (6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_drafts" (
    "case_number" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "author" TEXT NOT NULL,
    "topic" TEXT,
    "evidence" JSONB NOT NULL,
    "based_on_inbound_revision" INTEGER NOT NULL,

    CONSTRAINT "support_drafts_pkey" PRIMARY KEY ("case_number")
);

-- CreateTable
CREATE TABLE "support_source_events" (
    "key" TEXT NOT NULL,
    "signature" TEXT,
    "case_number" INTEGER,
    "revision" INTEGER NOT NULL,

    CONSTRAINT "support_source_events_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "support_events" (
    "cursor" SERIAL NOT NULL,
    "case_number" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ (6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_events_pkey" PRIMARY KEY ("cursor")
);

-- CreateTable
CREATE TABLE "support_write_receipts" (
    "actor" TEXT NOT NULL,
    "request_id" TEXT NOT NULL,
    "signature" TEXT NOT NULL,
    "case_number" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL,

    CONSTRAINT "support_write_receipts_pkey" PRIMARY KEY ("actor", "request_id")
);

-- CreateTable
CREATE TABLE "support_deliveries" (
    "id" UUID NOT NULL,
    "case_number" INTEGER NOT NULL,
    "message_id" UUID NOT NULL,
    "product" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "conversation_id" TEXT NOT NULL,
    "requester_id" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "attempt_id" UUID,
    "attempt_key" TEXT,
    "external_receipt" TEXT,
    "claimed_at" TIMESTAMPTZ (6),
    "created_at" TIMESTAMPTZ (6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "support_cases_product_state_number_idx" ON "support_cases" (
    "product", "state", "number"
);

-- CreateIndex
CREATE INDEX "support_cases_product_environment_channel_requester_id_numb_idx"
ON "support_cases" (
    "product", "environment", "channel", "requester_id", "number"
);

-- CreateIndex
CREATE INDEX "support_cases_state_due_at_idx" ON "support_cases" (
    "state", "due_at"
);

-- CreateIndex
CREATE INDEX "support_cases_tracker_id_idx" ON "support_cases" ("tracker_id");

-- CreateIndex
CREATE UNIQUE INDEX
"support_cases_product_environment_channel_conversation_id_key"
ON "support_cases" (
    "product", "environment", "channel", "conversation_id"
);

-- CreateIndex
CREATE UNIQUE INDEX "support_messages_case_number_sequence_key"
ON "support_messages" (
    "case_number", "sequence"
);

-- CreateIndex
CREATE INDEX "support_source_events_case_number_idx"
ON "support_source_events" (
    "case_number"
);

-- CreateIndex
CREATE INDEX "support_events_case_number_cursor_idx" ON "support_events" (
    "case_number", "cursor"
);

-- CreateIndex
CREATE INDEX "support_write_receipts_case_number_idx"
ON "support_write_receipts" (
    "case_number"
);

-- CreateIndex
CREATE UNIQUE INDEX "support_deliveries_message_id_key"
ON "support_deliveries" (
    "message_id"
);

-- CreateIndex
CREATE UNIQUE INDEX "support_deliveries_attempt_key_key"
ON "support_deliveries" (
    "attempt_key"
);

-- CreateIndex
CREATE INDEX "support_deliveries_product_environment_channel_state_create_idx"
ON "support_deliveries" (
    "product", "environment", "channel", "state", "created_at", "id"
);

-- CreateIndex
CREATE INDEX "support_deliveries_case_number_created_at_idx"
ON "support_deliveries" (
    "case_number", "created_at"
);

-- AddForeignKey
ALTER TABLE "support_messages"
ADD CONSTRAINT "support_messages_case_number_fkey"
FOREIGN KEY ("case_number")
REFERENCES "support_cases" ("number")
ON DELETE CASCADE
ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_drafts"
ADD CONSTRAINT "support_drafts_case_number_fkey"
FOREIGN KEY ("case_number")
REFERENCES "support_cases" ("number")
ON DELETE CASCADE
ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_source_events"
ADD CONSTRAINT "support_source_events_case_number_fkey"
FOREIGN KEY ("case_number")
REFERENCES "support_cases" ("number")
ON DELETE SET NULL
ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_events"
ADD CONSTRAINT "support_events_case_number_fkey"
FOREIGN KEY ("case_number")
REFERENCES "support_cases" ("number")
ON DELETE CASCADE
ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_write_receipts"
ADD CONSTRAINT "support_write_receipts_case_number_fkey"
FOREIGN KEY ("case_number")
REFERENCES "support_cases" ("number")
ON DELETE CASCADE
ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_deliveries"
ADD CONSTRAINT "support_deliveries_case_number_fkey"
FOREIGN KEY ("case_number")
REFERENCES "support_cases" ("number")
ON DELETE CASCADE
ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_deliveries"
ADD CONSTRAINT "support_deliveries_message_id_fkey"
FOREIGN KEY ("message_id")
REFERENCES "support_messages" ("id")
ON DELETE CASCADE
ON UPDATE CASCADE;
