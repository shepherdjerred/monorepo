-- AlterTable
SET lock_timeout = '5s';
SET statement_timeout = '30s';

ALTER TABLE "mailbox_folders" ADD COLUMN "delta_link" TEXT;

ALTER TABLE "mailbox_messages" ADD COLUMN "provider_message_id" TEXT;
