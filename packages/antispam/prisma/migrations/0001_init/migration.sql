-- Initial schema for antispam

CREATE TABLE "account_policies" (
  "account_id" TEXT NOT NULL,
  "email_address" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "mode" TEXT NOT NULL DEFAULT 'shadow',
  "target_folder" TEXT NOT NULL DEFAULT 'Suspected Spam',
  "recruiting_policy" TEXT NOT NULL DEFAULT 'keep_inbox',
  "referral_policy" TEXT NOT NULL DEFAULT 'keep_inbox',
  "filter_marketing" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "account_policies_pkey" PRIMARY KEY ("account_id")
);

CREATE UNIQUE INDEX "account_policies_email_address_key" ON "account_policies"("email_address");

CREATE TABLE "verdicts" (
  "id" TEXT NOT NULL,
  "account_id" TEXT NOT NULL,
  "mailbox_message_id" TEXT NOT NULL,
  "mailbox_event_seq" BIGINT NOT NULL,
  "stage" TEXT NOT NULL,
  "tier_used" TEXT NOT NULL,
  "verdict" TEXT NOT NULL,
  "confidence" DOUBLE PRECISION NOT NULL,
  "category" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "model_id" TEXT,
  "action_status" TEXT NOT NULL,
  "target_folder" TEXT,
  "mailbox_action_id" TEXT,
  "alias_class" TEXT NOT NULL,
  "delivered_to" TEXT,
  "from_address" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "excerpt_text" TEXT,
  "pitch_indicators_json" TEXT NOT NULL DEFAULT '[]',
  "obfuscation_flags_json" TEXT NOT NULL DEFAULT '[]',
  "auth_summary" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "verdicts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "verdicts_mailbox_message_id_key" ON "verdicts"("mailbox_message_id");
CREATE INDEX "verdicts_account_id_created_at_idx" ON "verdicts"("account_id", "created_at");
CREATE INDEX "verdicts_verdict_created_at_idx" ON "verdicts"("verdict", "created_at");
CREATE INDEX "verdicts_delivered_to_idx" ON "verdicts"("delivered_to");

CREATE TABLE "rules" (
  "id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "scope_account_id" TEXT,
  "match_field" TEXT,
  "match_value" TEXT,
  "prompt_text" TEXT,
  "action" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "rules_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "feedback_events" (
  "id" TEXT NOT NULL,
  "verdict_id" TEXT,
  "mailbox_message_id" TEXT NOT NULL,
  "account_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "from_address" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "notes" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "feedback_events_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "rescued_messages" (
  "mailbox_message_id" TEXT NOT NULL,
  "account_id" TEXT NOT NULL,
  "from_address" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "rescued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "rescued_messages_pkey" PRIMARY KEY ("mailbox_message_id")
);

CREATE TABLE "alias_stats" (
  "id" TEXT NOT NULL,
  "account_id" TEXT NOT NULL,
  "delivered_to" TEXT NOT NULL,
  "total_count" INTEGER NOT NULL DEFAULT 0,
  "spam_count" INTEGER NOT NULL DEFAULT 0,
  "rescued_count" INTEGER NOT NULL DEFAULT 0,
  "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "alias_stats_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "alias_stats_account_id_delivered_to_key" ON "alias_stats"("account_id", "delivered_to");

CREATE TABLE "spray_fingerprints" (
  "id" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "account_id" TEXT NOT NULL,
  "delivered_to" TEXT NOT NULL,
  "from_address" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "spray_fingerprints_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "spray_fingerprints_fingerprint_seen_at_idx" ON "spray_fingerprints"("fingerprint", "seen_at");

CREATE TABLE "consumer_cursors" (
  "consumer_id" TEXT NOT NULL DEFAULT 'antispam',
  "last_event_seq" BIGINT NOT NULL DEFAULT 0,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "consumer_cursors_pkey" PRIMARY KEY ("consumer_id")
);
