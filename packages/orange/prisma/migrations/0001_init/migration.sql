-- CreateEnum
CREATE TYPE "NoteColor" AS ENUM ('NONE', 'AMBER', 'GREEN', 'BLUE', 'RED', 'GRAY');

-- CreateEnum
CREATE TYPE "SavedKind" AS ENUM ('BOOKMARK', 'HN_FAVORITE');

-- CreateEnum
CREATE TYPE "MuteFilterKind" AS ENUM ('DOMAIN', 'KEYWORD');

-- CreateTable
CREATE TABLE "hn_accounts" (
    "id" TEXT NOT NULL,
    "hn_username" TEXT NOT NULL,
    "hn_username_lower" TEXT NOT NULL,
    "encrypted_hn_cookie" TEXT NOT NULL,
    "orange_session_valid" BOOLEAN NOT NULL DEFAULT true,
    "hn_karma" INTEGER,
    "hn_synced_at" TIMESTAMPTZ(6),
    "preferences" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "hn_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orange_sessions" (
    "id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "user_agent" TEXT,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "orange_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hn_user_notes" (
    "id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "target_username" TEXT NOT NULL,
    "target_username_lower" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "tag" TEXT,
    "color" "NoteColor" NOT NULL DEFAULT 'NONE',
    "muted" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "hn_user_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hn_story_visits" (
    "account_id" TEXT NOT NULL,
    "item_id" INTEGER NOT NULL,
    "last_visited_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_comment_count" INTEGER NOT NULL DEFAULT 0,
    "max_seen_comment_id" INTEGER NOT NULL DEFAULT 0,
    "visited_count" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "hn_story_visits_pkey" PRIMARY KEY ("account_id","item_id")
);

-- CreateTable
CREATE TABLE "hn_saved_items" (
    "account_id" TEXT NOT NULL,
    "item_id" INTEGER NOT NULL,
    "kind" "SavedKind" NOT NULL,
    "title_snapshot" TEXT,
    "url_snapshot" TEXT,
    "author_snapshot" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hn_saved_items_pkey" PRIMARY KEY ("account_id","item_id","kind")
);

-- CreateTable
CREATE TABLE "hn_hidden_items" (
    "account_id" TEXT NOT NULL,
    "item_id" INTEGER NOT NULL,
    "synced_to_hn" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hn_hidden_items_pkey" PRIMARY KEY ("account_id","item_id")
);

-- CreateTable
CREATE TABLE "hn_upvoted_items" (
    "account_id" TEXT NOT NULL,
    "item_id" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hn_upvoted_items_pkey" PRIMARY KEY ("account_id","item_id")
);

-- CreateTable
CREATE TABLE "hn_mute_filters" (
    "id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "kind" "MuteFilterKind" NOT NULL,
    "pattern" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hn_mute_filters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hn_story_rank_snapshots" (
    "item_id" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "url" TEXT,
    "domain" TEXT,
    "by" TEXT NOT NULL,
    "story_time" TIMESTAMPTZ(6) NOT NULL,
    "best_rank" INTEGER NOT NULL,
    "current_rank" INTEGER,
    "score" INTEGER NOT NULL DEFAULT 0,
    "descendants" INTEGER NOT NULL DEFAULT 0,
    "first_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hn_story_rank_snapshots_pkey" PRIMARY KEY ("item_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "hn_accounts_hn_username_key" ON "hn_accounts"("hn_username");

-- CreateIndex
CREATE UNIQUE INDEX "hn_accounts_hn_username_lower_key" ON "hn_accounts"("hn_username_lower");

-- CreateIndex
CREATE UNIQUE INDEX "orange_sessions_token_hash_key" ON "orange_sessions"("token_hash");

-- CreateIndex
CREATE INDEX "orange_sessions_account_id_idx" ON "orange_sessions"("account_id");

-- CreateIndex
CREATE INDEX "orange_sessions_expires_at_idx" ON "orange_sessions"("expires_at");

-- CreateIndex
CREATE INDEX "hn_user_notes_account_id_muted_idx" ON "hn_user_notes"("account_id", "muted");

-- CreateIndex
CREATE UNIQUE INDEX "hn_user_notes_account_id_target_username_lower_key" ON "hn_user_notes"("account_id", "target_username_lower");

-- CreateIndex
CREATE INDEX "hn_story_visits_account_id_last_visited_at_idx" ON "hn_story_visits"("account_id", "last_visited_at" DESC);

-- CreateIndex
CREATE INDEX "hn_saved_items_account_id_created_at_idx" ON "hn_saved_items"("account_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "hn_mute_filters_account_id_kind_pattern_key" ON "hn_mute_filters"("account_id", "kind", "pattern");

-- CreateIndex
CREATE INDEX "hn_story_rank_snapshots_story_time_idx" ON "hn_story_rank_snapshots"("story_time" DESC);

-- CreateIndex
CREATE INDEX "hn_story_rank_snapshots_best_rank_story_time_idx" ON "hn_story_rank_snapshots"("best_rank", "story_time" DESC);

-- AddForeignKey
ALTER TABLE "orange_sessions" ADD CONSTRAINT "orange_sessions_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "hn_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hn_user_notes" ADD CONSTRAINT "hn_user_notes_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "hn_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hn_story_visits" ADD CONSTRAINT "hn_story_visits_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "hn_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hn_saved_items" ADD CONSTRAINT "hn_saved_items_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "hn_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hn_hidden_items" ADD CONSTRAINT "hn_hidden_items_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "hn_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hn_upvoted_items" ADD CONSTRAINT "hn_upvoted_items_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "hn_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hn_mute_filters" ADD CONSTRAINT "hn_mute_filters_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "hn_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
