SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';

ALTER TABLE "scout_sender_policy"
ADD COLUMN "erased_at" TIMESTAMPTZ (6);
