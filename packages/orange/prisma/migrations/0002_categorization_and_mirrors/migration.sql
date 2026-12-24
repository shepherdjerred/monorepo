-- CreateEnum
CREATE TYPE "CategoryAction" AS ENUM ('OFF', 'HIDE', 'DIM', 'TAG');

-- CreateEnum
CREATE TYPE "CategoryThreshold" AS ENUM ('STRICT', 'BALANCED', 'BROAD');

-- CreateEnum
CREATE TYPE "FolderSortMode" AS ENUM ('TOP', 'CHRONO', 'NEW');

-- CreateTable
CREATE TABLE "orange_story_enrichments" (
    "hn_item_id" INTEGER NOT NULL,
    "url" TEXT,
    "canonical_url" TEXT,
    "domain" TEXT,
    "content_source" TEXT NOT NULL,
    "extracted_title" TEXT,
    "excerpt" TEXT NOT NULL DEFAULT '',
    "content_hash" TEXT NOT NULL,
    "mirrors_json" JSONB NOT NULL DEFAULT '[]',
    "tweet_preview_json" JSONB,
    "enriched_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "categorized_at" TIMESTAMPTZ(6),
    "comment_scan_count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "orange_story_enrichments_pkey" PRIMARY KEY ("hn_item_id")
);

-- CreateTable
CREATE TABLE "orange_category_rules" (
    "id" TEXT NOT NULL,
    "account_id" TEXT,
    "is_preset" BOOLEAN NOT NULL DEFAULT false,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "prompt_text" TEXT NOT NULL,
    "normalized_hash" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "orange_category_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orange_account_category_prefs" (
    "account_id" TEXT NOT NULL,
    "rule_id" TEXT NOT NULL,
    "action" "CategoryAction" NOT NULL DEFAULT 'OFF',
    "threshold" "CategoryThreshold" NOT NULL DEFAULT 'BALANCED',
    "tag_color" "NoteColor" NOT NULL DEFAULT 'GRAY',
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "orange_account_category_prefs_pkey" PRIMARY KEY ("account_id","rule_id")
);

-- CreateTable
CREATE TABLE "orange_category_folders" (
    "id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "include_rule_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "exclude_rule_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sort_mode" "FolderSortMode" NOT NULL DEFAULT 'TOP',
    "pinned_in_nav" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "orange_category_folders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orange_story_category_scores" (
    "hn_item_id" INTEGER NOT NULL,
    "predicate_hash" TEXT NOT NULL,
    "probability" DOUBLE PRECISION NOT NULL,
    "model" TEXT NOT NULL,
    "evaluated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "orange_story_category_scores_pkey" PRIMARY KEY ("hn_item_id","predicate_hash")
);

-- CreateTable
CREATE TABLE "orange_llm_spend_ledger" (
    "id" TEXT NOT NULL,
    "month_key" TEXT NOT NULL,
    "workload" TEXT NOT NULL,
    "story_count" INTEGER NOT NULL,
    "predicate_count" INTEGER NOT NULL,
    "input_tokens" INTEGER NOT NULL,
    "cached_input_tokens" INTEGER NOT NULL DEFAULT 0,
    "cache_write_tokens" INTEGER NOT NULL DEFAULT 0,
    "estimated_usd" DOUBLE PRECISION NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "orange_llm_spend_ledger_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "orange_story_enrichments_enriched_at_idx" ON "orange_story_enrichments"("enriched_at" DESC);

-- CreateIndex
CREATE INDEX "orange_story_enrichments_categorized_at_idx" ON "orange_story_enrichments"("categorized_at" DESC);

-- CreateIndex
CREATE INDEX "orange_category_rules_is_preset_position_idx" ON "orange_category_rules"("is_preset", "position");

-- CreateIndex
CREATE INDEX "orange_category_rules_normalized_hash_idx" ON "orange_category_rules"("normalized_hash");

-- CreateIndex
CREATE UNIQUE INDEX "orange_category_rules_account_id_slug_key" ON "orange_category_rules"("account_id", "slug");

-- CreateIndex
CREATE INDEX "orange_account_category_prefs_account_id_idx" ON "orange_account_category_prefs"("account_id");

-- CreateIndex
CREATE INDEX "orange_category_folders_account_id_position_idx" ON "orange_category_folders"("account_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "orange_category_folders_account_id_slug_key" ON "orange_category_folders"("account_id", "slug");

-- CreateIndex
CREATE INDEX "orange_story_category_scores_predicate_hash_probability_idx" ON "orange_story_category_scores"("predicate_hash", "probability" DESC);

-- CreateIndex
CREATE INDEX "orange_story_category_scores_evaluated_at_idx" ON "orange_story_category_scores"("evaluated_at" DESC);

-- CreateIndex
CREATE INDEX "orange_llm_spend_ledger_month_key_created_at_idx" ON "orange_llm_spend_ledger"("month_key", "created_at" DESC);

-- AddForeignKey
ALTER TABLE "orange_category_rules" ADD CONSTRAINT "orange_category_rules_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "hn_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orange_account_category_prefs" ADD CONSTRAINT "orange_account_category_prefs_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "hn_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orange_account_category_prefs" ADD CONSTRAINT "orange_account_category_prefs_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "orange_category_rules"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orange_category_folders" ADD CONSTRAINT "orange_category_folders_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "hn_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
