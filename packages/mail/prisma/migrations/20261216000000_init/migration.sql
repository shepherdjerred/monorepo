-- CreateEnum
CREATE TYPE "message_protocol" AS ENUM ('http', 'smtp');

-- CreateEnum
CREATE TYPE "message_status" AS ENUM ('queued', 'sending', 'retrying', 'sent', 'failed');

-- CreateEnum
CREATE TYPE "attempt_outcome" AS ENUM ('sent', 'transient_error', 'permanent_error');

-- CreateTable
CREATE TABLE "meta" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,

    CONSTRAINT "meta_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "messages" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "protocol" "message_protocol" NOT NULL,
    "idempotency_key" TEXT,
    "rfc_message_id" TEXT NOT NULL,
    "mail_from" TEXT NOT NULL,
    "rcpt_to_json" TEXT NOT NULL,
    "from_header" TEXT NOT NULL,
    "to_header" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "tag" TEXT,
    "plain_body" TEXT,
    "html_body" TEXT,
    "headers_json" TEXT NOT NULL,
    "raw_mime" BYTEA NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "status" "message_status" NOT NULL,
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TEXT NOT NULL,
    "claimed_at" TEXT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    "sent_at" TEXT,
    "failed_at" TEXT,
    "last_smtp_code" INTEGER,
    "last_smtp_response" TEXT,
    "last_error" TEXT,

    CONSTRAINT "messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_attempts" (
    "id" SERIAL NOT NULL,
    "message_id" TEXT NOT NULL,
    "attempt_number" INTEGER NOT NULL,
    "started_at" TEXT NOT NULL,
    "finished_at" TEXT NOT NULL,
    "duration_ms" INTEGER NOT NULL,
    "outcome" "attempt_outcome" NOT NULL,
    "smtp_code" INTEGER,
    "smtp_response" TEXT,
    "error" TEXT,

    CONSTRAINT "delivery_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "idx_messages_client_idempotency" ON "messages"("client_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "idx_messages_status_next_attempt" ON "messages"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "idx_messages_client_created" ON "messages"("client_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "idx_messages_created" ON "messages"("created_at" DESC);

-- CreateIndex
CREATE INDEX "idx_delivery_attempts_message_attempt" ON "delivery_attempts"("message_id", "attempt_number");

-- AddForeignKey
ALTER TABLE "delivery_attempts" ADD CONSTRAINT "delivery_attempts_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
