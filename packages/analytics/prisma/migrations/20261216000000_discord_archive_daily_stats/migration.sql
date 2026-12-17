-- Discord guild archive aggregates. Generic across guilds, keyed by guild_key
-- (for example "tsmc"); days are UTC calendar dates. These tables are not
-- subject to the 24-month events retention.

CREATE TABLE "discord_guild_daily" (
    "guild_key" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "messages" INTEGER NOT NULL DEFAULT 0,
    "active_authors" INTEGER NOT NULL DEFAULT 0,
    "new_authors" INTEGER NOT NULL DEFAULT 0,
    "joins" INTEGER NOT NULL DEFAULT 0,
    "leaves" INTEGER NOT NULL DEFAULT 0,
    "member_count" INTEGER,
    "deleted_messages" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "discord_guild_daily_pkey" PRIMARY KEY ("guild_key", "day")
);

CREATE TABLE "discord_channel_daily" (
    "guild_key" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "channel_id" TEXT NOT NULL,
    "channel_name" TEXT NOT NULL,
    "parent_id" TEXT,
    "messages" INTEGER NOT NULL DEFAULT 0,
    "active_authors" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "discord_channel_daily_pkey" PRIMARY KEY ("guild_key", "day", "channel_id")
);

CREATE TABLE "discord_author_daily" (
    "guild_key" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "author_id" TEXT NOT NULL,
    "messages" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "discord_author_daily_pkey" PRIMARY KEY ("guild_key", "day", "author_id")
);

CREATE TABLE "discord_member" (
    "guild_key" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "global_name" TEXT,
    "bot" BOOLEAN NOT NULL DEFAULT false,
    "joined_at" TIMESTAMPTZ(6),
    "left_at" TIMESTAMPTZ(6),
    "role_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "last_seen_snapshot_id" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "discord_member_pkey" PRIMARY KEY ("guild_key", "user_id")
);

-- The (guild_key, day, ...) primary keys already serve day-range scans; these
-- serve per-channel and per-author series and member join/leave lookups.
CREATE INDEX "discord_channel_daily_guild_key_channel_id_day_idx" ON "discord_channel_daily"("guild_key", "channel_id", "day");
CREATE INDEX "discord_author_daily_guild_key_author_id_day_idx" ON "discord_author_daily"("guild_key", "author_id", "day");
CREATE INDEX "discord_member_guild_key_joined_at_idx" ON "discord_member"("guild_key", "joined_at");
CREATE INDEX "discord_member_guild_key_left_at_idx" ON "discord_member"("guild_key", "left_at");

GRANT SELECT ON TABLE
    "discord_guild_daily",
    "discord_channel_daily",
    "discord_author_daily",
    "discord_member"
TO analytics_ro;
