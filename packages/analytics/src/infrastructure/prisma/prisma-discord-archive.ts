import type { Pool } from "pg";
import type {
  DiscordArchiveDailyStatsSyncPayload,
  DiscordArchiveDailyStatsSyncResult,
  DiscordArchiveMembersSyncPayload,
  DiscordArchiveMembersSyncResult,
} from "#shared/ingest-contract.ts";
import { discordArchiveRangeDays } from "#shared/ingest-contract.ts";
import {
  DISCORD_ARCHIVE_ACTIVE_WINDOWS,
  DISCORD_ARCHIVE_TOP_CHANNEL_DAYS,
  DISCORD_ARCHIVE_TREND_DAYS,
  denseDiscordArchiveDays,
  emptyDiscordArchiveStats,
  shiftUtcDay,
  type DiscordArchiveStats,
} from "#infrastructure/discord-archive-stats.ts";
import { toNumber } from "./prisma-sql-helpers.ts";

/**
 * Replaces the guild, channel, and author daily rows for the payload's guild
 * inside its inclusive day range in one transaction, so replays are idempotent
 * and days that became empty are cleared.
 */
export async function prismaReplaceDiscordArchiveDailyStats(
  pool: Pool,
  payload: DiscordArchiveDailyStatsSyncPayload,
): Promise<DiscordArchiveDailyStatsSyncResult> {
  const client = await pool.connect();
  let failed = false;
  try {
    await client.query("BEGIN");
    const range = [
      payload.guildKey,
      payload.rangeStartDay,
      payload.rangeEndDay,
    ];
    for (const table of [
      "discord_guild_daily",
      "discord_channel_daily",
      "discord_author_daily",
    ]) {
      await client.query(
        `DELETE FROM "${table}"
         WHERE "guild_key" = $1 AND "day" >= $2::date AND "day" <= $3::date`,
        range,
      );
    }
    await client.query(
      `INSERT INTO "discord_guild_daily" (
         "guild_key", "day", "messages", "active_authors", "new_authors",
         "joins", "leaves", "member_count", "deleted_messages", "updated_at"
       )
       SELECT $1::text, r."day", r."messages", r."activeAuthors", r."newAuthors",
              r."joins", r."leaves", r."memberCount", r."deletedMessages", NOW()
       FROM jsonb_to_recordset($2::jsonb) AS r(
         "day" date, "messages" int, "activeAuthors" int, "newAuthors" int,
         "joins" int, "leaves" int, "memberCount" int, "deletedMessages" int
       )`,
      [payload.guildKey, JSON.stringify(payload.guildDays)],
    );
    await client.query(
      `INSERT INTO "discord_channel_daily" (
         "guild_key", "day", "channel_id", "channel_name", "parent_id",
         "messages", "active_authors", "updated_at"
       )
       SELECT $1::text, r."day", r."channelId", r."channelName", r."parentId",
              r."messages", r."activeAuthors", NOW()
       FROM jsonb_to_recordset($2::jsonb) AS r(
         "day" date, "channelId" text, "channelName" text, "parentId" text,
         "messages" int, "activeAuthors" int
       )`,
      [payload.guildKey, JSON.stringify(payload.channelDays)],
    );
    await client.query(
      `INSERT INTO "discord_author_daily" (
         "guild_key", "day", "author_id", "messages", "updated_at"
       )
       SELECT $1::text, r."day", r."authorId", r."messages", NOW()
       FROM jsonb_to_recordset($2::jsonb) AS r(
         "day" date, "authorId" text, "messages" int
       )`,
      [payload.guildKey, JSON.stringify(payload.authorDays)],
    );
    await client.query("COMMIT");
  } catch (error) {
    failed = true;
    await client.query("ROLLBACK").catch(() => null);
    throw error;
  } finally {
    client.release(failed);
  }
  return {
    days: discordArchiveRangeDays(payload.rangeStartDay, payload.rangeEndDay),
    guildRows: payload.guildDays.length,
    channelRows: payload.channelDays.length,
    authorRows: payload.authorDays.length,
  };
}

/**
 * Upserts one chunk of a member snapshot; the final chunk marks members of the
 * guild that the snapshot did not see as left at `capturedAt`.
 */
export async function prismaUpsertDiscordArchiveMembers(
  pool: Pool,
  payload: DiscordArchiveMembersSyncPayload,
): Promise<DiscordArchiveMembersSyncResult> {
  const client = await pool.connect();
  let failed = false;
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO "discord_member" (
         "guild_key", "user_id", "username", "global_name", "bot", "joined_at",
         "left_at", "role_ids", "last_seen_snapshot_id", "updated_at"
       )
       SELECT $1::text, r."userId", r."username", r."globalName", r."bot",
              r."joinedAt", NULL,
              ARRAY(SELECT jsonb_array_elements_text(r."roleIds")),
              $3::uuid, NOW()
       FROM jsonb_to_recordset($2::jsonb) AS r(
         "userId" text, "username" text, "globalName" text, "bot" boolean,
         "joinedAt" timestamptz, "roleIds" jsonb
       )
       ON CONFLICT ("guild_key", "user_id") DO UPDATE SET
         "username" = EXCLUDED."username",
         "global_name" = EXCLUDED."global_name",
         "bot" = EXCLUDED."bot",
         "joined_at" = COALESCE(EXCLUDED."joined_at", "discord_member"."joined_at"),
         "left_at" = NULL,
         "role_ids" = EXCLUDED."role_ids",
         "last_seen_snapshot_id" = EXCLUDED."last_seen_snapshot_id",
         "updated_at" = NOW()`,
      [payload.guildKey, JSON.stringify(payload.members), payload.snapshotId],
    );
    let markedLeft = 0;
    if (payload.final) {
      const left = await client.query(
        `UPDATE "discord_member"
         SET "left_at" = $3::timestamptz, "updated_at" = NOW()
         WHERE "guild_key" = $1
           AND "last_seen_snapshot_id" <> $2::uuid
           AND "left_at" IS NULL`,
        [payload.guildKey, payload.snapshotId, payload.capturedAt],
      );
      markedLeft = left.rowCount ?? 0;
    }
    await client.query("COMMIT");
    return { upserted: payload.members.length, markedLeft };
  } catch (error) {
    failed = true;
    await client.query("ROLLBACK").catch(() => null);
    throw error;
  } finally {
    client.release(failed);
  }
}

export async function prismaGetDiscordArchiveStats(
  pool: Pool,
  guildKey: string,
): Promise<DiscordArchiveStats> {
  const latestRes = await pool.query<{ latest_day: string | null }>(
    `SELECT to_char(MAX("day"), 'YYYY-MM-DD') AS latest_day
     FROM "discord_guild_daily" WHERE "guild_key" = $1`,
    [guildKey],
  );
  const latestDay = latestRes.rows[0]?.latest_day ?? null;
  if (latestDay === null) return emptyDiscordArchiveStats(guildKey);

  const trendStart = shiftUtcDay(latestDay, -(DISCORD_ARCHIVE_TREND_DAYS - 1));
  const channelStart = shiftUtcDay(
    latestDay,
    -(DISCORD_ARCHIVE_TOP_CHANNEL_DAYS - 1),
  );
  const [shortWindow, longWindow] = DISCORD_ARCHIVE_ACTIVE_WINDOWS;
  const [dailyRes, activeRes, memberCountRes, channelsRes] = await Promise.all([
    pool.query<{
      day: string;
      messages: number;
      joins: number;
      leaves: number;
    }>(
      `SELECT to_char("day", 'YYYY-MM-DD') AS day, "messages", "joins", "leaves"
       FROM "discord_guild_daily"
       WHERE "guild_key" = $1 AND "day" >= $2::date AND "day" <= $3::date
       ORDER BY "day"`,
      [guildKey, trendStart, latestDay],
    ),
    pool.query<{ active_short: string; active_long: string }>(
      `SELECT
         COUNT(DISTINCT "author_id") FILTER (WHERE "day" >= $3::date) AS active_short,
         COUNT(DISTINCT "author_id") AS active_long
       FROM "discord_author_daily"
       WHERE "guild_key" = $1 AND "day" >= $2::date AND "day" <= $4::date`,
      [
        guildKey,
        shiftUtcDay(latestDay, -(longWindow - 1)),
        shiftUtcDay(latestDay, -(shortWindow - 1)),
        latestDay,
      ],
    ),
    pool.query<{ day: string; member_count: number }>(
      `SELECT to_char("day", 'YYYY-MM-DD') AS day, "member_count"
       FROM "discord_guild_daily"
       WHERE "guild_key" = $1 AND "member_count" IS NOT NULL
       ORDER BY "day" DESC LIMIT 1`,
      [guildKey],
    ),
    pool.query<{
      channel_id: string;
      channel_name: string;
      messages: string;
      author_days: string;
    }>(
      `SELECT
         "channel_id",
         (ARRAY_AGG("channel_name" ORDER BY "day" DESC))[1] AS channel_name,
         SUM("messages") AS messages,
         SUM("active_authors") AS author_days
       FROM "discord_channel_daily"
       WHERE "guild_key" = $1 AND "day" >= $2::date AND "day" <= $3::date
       GROUP BY "channel_id"
       ORDER BY SUM("messages") DESC, "channel_id"
       LIMIT 10`,
      [guildKey, channelStart, latestDay],
    ),
  ]);

  const active = activeRes.rows[0];
  const memberCountRow = memberCountRes.rows[0];
  return {
    guildKey,
    latestDay,
    daily: denseDiscordArchiveDays(
      latestDay,
      DISCORD_ARCHIVE_TREND_DAYS,
      dailyRes.rows,
    ),
    activeMembers7d: toNumber(active?.active_short),
    activeMembers30d: toNumber(active?.active_long),
    memberCount:
      memberCountRow === undefined
        ? null
        : { day: memberCountRow.day, count: memberCountRow.member_count },
    topChannels: channelsRes.rows.map((row) => ({
      channelId: row.channel_id,
      channelName: row.channel_name,
      messages: toNumber(row.messages),
      authorDays: toNumber(row.author_days),
    })),
  };
}
