import {
  DISCORD_ARCHIVE_MAX_AUTHOR_DAYS,
  DISCORD_ARCHIVE_MAX_CHANNEL_DAYS,
  DISCORD_ARCHIVE_MAX_MEMBERS_PER_CHUNK,
  DISCORD_ARCHIVE_MAX_RANGE_DAYS,
  type DiscordArchiveAuthorDayInput,
  type DiscordArchiveChannelDayInput,
  type DiscordArchiveGuildDayInput,
} from "@shepherdjerred/analytics/shared/ingest-contract.ts";
import type { DailyStats } from "#shared/discord-archive/analytics/daily-stats.ts";

export type DailyStatsChunk = {
  rangeStartDay: string;
  rangeEndDay: string;
  guildDays: DiscordArchiveGuildDayInput[];
  channelDays: DiscordArchiveChannelDayInput[];
  authorDays: DiscordArchiveAuthorDayInput[];
};

function groupByDay<Row extends { day: string }>(
  rows: readonly Row[],
): Map<string, Row[]> {
  const byDay = new Map<string, Row[]>();
  for (const row of rows) {
    const group = byDay.get(row.day) ?? [];
    group.push(row);
    byDay.set(row.day, group);
  }
  return byDay;
}

/**
 * Splits the stats into consecutive day ranges that each fit Analytics'
 * request limits: at most 31 days, 10 000 channel-day rows and 25 000
 * author-day rows. Ranges are greedy from the first day, so the same stats
 * always split the same way, and together they cover every day exactly once
 * (the server replaces all rows inside a range, so zero days are cleared).
 * A single day that alone exceeds a row cap cannot be split and throws.
 */
export function planDailyStatsChunks(stats: DailyStats): DailyStatsChunk[] {
  const channelsByDay = groupByDay(stats.channelDays);
  const authorsByDay = groupByDay(stats.authorDays);
  const chunks: DailyStatsChunk[] = [];
  let current: DailyStatsChunk | undefined;
  for (const guildDay of stats.guildDays) {
    const channels = channelsByDay.get(guildDay.day) ?? [];
    const authors = authorsByDay.get(guildDay.day) ?? [];
    if (
      channels.length > DISCORD_ARCHIVE_MAX_CHANNEL_DAYS ||
      authors.length > DISCORD_ARCHIVE_MAX_AUTHOR_DAYS
    ) {
      throw new Error(
        `${guildDay.day} alone has ${String(channels.length)} channel rows and ${String(authors.length)} author rows, over the ingest limits`,
      );
    }
    if (
      current !== undefined &&
      current.guildDays.length < DISCORD_ARCHIVE_MAX_RANGE_DAYS &&
      current.channelDays.length + channels.length <=
        DISCORD_ARCHIVE_MAX_CHANNEL_DAYS &&
      current.authorDays.length + authors.length <=
        DISCORD_ARCHIVE_MAX_AUTHOR_DAYS
    ) {
      current.rangeEndDay = guildDay.day;
      current.guildDays.push(guildDay);
      current.channelDays.push(...channels);
      current.authorDays.push(...authors);
      continue;
    }
    current = {
      rangeStartDay: guildDay.day,
      rangeEndDay: guildDay.day,
      guildDays: [guildDay],
      channelDays: [...channels],
      authorDays: [...authors],
    };
    chunks.push(current);
  }
  return chunks;
}

/**
 * Chunks a member list for upload. `final` is true only on the last chunk,
 * which tells Analytics to mark every member not seen in the snapshot as
 * left; an empty list still sends one final chunk for that reason.
 */
export function planMemberChunks<Member>(
  members: readonly Member[],
): { members: Member[]; final: boolean }[] {
  const size = DISCORD_ARCHIVE_MAX_MEMBERS_PER_CHUNK;
  const chunkCount = Math.max(1, Math.ceil(members.length / size));
  return Array.from({ length: chunkCount }, (_unused, index) => ({
    members: members.slice(index * size, (index + 1) * size),
    final: index === chunkCount - 1,
  }));
}
