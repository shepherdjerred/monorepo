-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "MailboxProvider" AS ENUM ('fastmail', 'gmail', 'outlook_live', 'outlook_m365');

-- CreateEnum
CREATE TYPE "MailboxAuthMode" AS ENUM ('app_password', 'xoauth2');

-- CreateEnum
CREATE TYPE "MailboxTransportKey" AS ENUM ('imap_idle', 'ms_graph');

-- CreateEnum
CREATE TYPE "FolderWatchMode" AS ENUM ('idle', 'headers_only', 'rescue_poll');

-- CreateEnum
CREATE TYPE "MailboxEventKind" AS ENUM ('message.arrived', 'message.moved');

-- CreateEnum
CREATE TYPE "ConsumerScope" AS ENUM ('read_only', 'read_move_only');

-- CreateTable
CREATE TABLE "mailbox_accounts" (
    "id" TEXT NOT NULL,
    "provider" "MailboxProvider" NOT NULL,
    "email_address" TEXT NOT NULL,
    "imap_host" TEXT NOT NULL,
    "imap_port" INTEGER NOT NULL DEFAULT 993,
    "auth_mode" "MailboxAuthMode" NOT NULL,
    "transport_key" "MailboxTransportKey" NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "mailbox_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mailbox_folders" (
    "id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "folder_path" TEXT NOT NULL,
    "watch_mode" "FolderWatchMode" NOT NULL DEFAULT 'idle',
    "uid_validity" BIGINT,
    "highest_mod_seq" BIGINT,
    "last_seen_uid" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "mailbox_folders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mailbox_messages" (
    "id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "stable_key" TEXT NOT NULL,
    "folder_id" TEXT NOT NULL,
    "current_uid" INTEGER NOT NULL,
    "s3_raw_key" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "from_address" TEXT NOT NULL,
    "to_addresses" JSONB NOT NULL,
    "received_at" TIMESTAMPTZ(6) NOT NULL,
    "excerpt_text" TEXT NOT NULL,
    "reply_to" TEXT,
    "return_path" TEXT,
    "delivered_to" TEXT,
    "in_reply_to" TEXT,
    "references_header" TEXT,
    "authentication_results" TEXT,
    "list_unsubscribe" TEXT,
    "list_id" TEXT,
    "x_spam_headers_json" JSONB NOT NULL,
    "content_sha256" TEXT NOT NULL,
    "event_seq" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "mailbox_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mailbox_events" (
    "event_seq" BIGSERIAL NOT NULL,
    "kind" "MailboxEventKind" NOT NULL,
    "account_id" TEXT NOT NULL,
    "message_id" TEXT NOT NULL,
    "from_folder_path" TEXT,
    "to_folder_path" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mailbox_events_pkey" PRIMARY KEY ("event_seq")
);

-- CreateTable
CREATE TABLE "mailbox_action_logs" (
    "id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "message_id" TEXT NOT NULL,
    "previous_folder" TEXT NOT NULL,
    "target_folder" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "undo_action" JSONB NOT NULL,
    "actor_consumer_id" TEXT NOT NULL,
    "applied_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mailbox_action_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consumer_tokens" (
    "id" TEXT NOT NULL,
    "consumer_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "scope" "ConsumerScope" NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consumer_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "mailbox_accounts_email_address_key" ON "mailbox_accounts"("email_address");

-- CreateIndex
CREATE UNIQUE INDEX "mailbox_folders_account_id_folder_path_key" ON "mailbox_folders"("account_id", "folder_path");

-- CreateIndex
CREATE INDEX "mailbox_messages_account_id_folder_id_current_uid_idx" ON "mailbox_messages"("account_id", "folder_id", "current_uid");

-- CreateIndex
CREATE INDEX "mailbox_messages_event_seq_idx" ON "mailbox_messages"("event_seq");

-- CreateIndex
CREATE UNIQUE INDEX "mailbox_messages_account_id_stable_key_key" ON "mailbox_messages"("account_id", "stable_key");

-- CreateIndex
CREATE INDEX "mailbox_events_account_id_event_seq_idx" ON "mailbox_events"("account_id", "event_seq");

-- CreateIndex
CREATE UNIQUE INDEX "mailbox_action_logs_idempotency_key_key" ON "mailbox_action_logs"("idempotency_key");

-- CreateIndex
CREATE INDEX "mailbox_action_logs_account_id_applied_at_idx" ON "mailbox_action_logs"("account_id", "applied_at");

-- CreateIndex
CREATE UNIQUE INDEX "consumer_tokens_token_hash_key" ON "consumer_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "consumer_tokens_consumer_id_idx" ON "consumer_tokens"("consumer_id");

-- AddForeignKey
ALTER TABLE "mailbox_folders" ADD CONSTRAINT "mailbox_folders_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "mailbox_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mailbox_messages" ADD CONSTRAINT "mailbox_messages_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "mailbox_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mailbox_messages" ADD CONSTRAINT "mailbox_messages_folder_id_fkey" FOREIGN KEY ("folder_id") REFERENCES "mailbox_folders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mailbox_events" ADD CONSTRAINT "mailbox_events_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "mailbox_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mailbox_events" ADD CONSTRAINT "mailbox_events_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "mailbox_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mailbox_action_logs" ADD CONSTRAINT "mailbox_action_logs_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "mailbox_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mailbox_action_logs" ADD CONSTRAINT "mailbox_action_logs_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "mailbox_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

