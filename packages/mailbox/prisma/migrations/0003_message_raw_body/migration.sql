SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- Full text of finance mail. Every other message keeps NULL.
ALTER TABLE "mailbox_messages" ADD COLUMN "raw_body" TEXT;
