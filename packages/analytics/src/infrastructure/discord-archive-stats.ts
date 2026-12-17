import { DAY_MS } from "./time-helpers.ts";

/** Dashboard windows for the Discord archive tiles, in UTC days. */
export const DISCORD_ARCHIVE_TREND_DAYS = 90;
export const DISCORD_ARCHIVE_TOP_CHANNEL_DAYS = 30;
export const DISCORD_ARCHIVE_ACTIVE_WINDOWS = [7, 30] as const;

export type DiscordArchiveStats = {
  readonly guildKey: string;
  /** Most recent archived UTC day; every window ends here. Null before any archive. */
  readonly latestDay: string | null;
  readonly daily: readonly {
    readonly day: string;
    readonly messages: number;
    readonly joins: number;
    readonly leaves: number;
  }[];
  readonly activeMembers7d: number;
  readonly activeMembers30d: number;
  /** Latest known guild member count from a structure snapshot. */
  readonly memberCount: {
    readonly day: string;
    readonly count: number;
  } | null;
  readonly topChannels: readonly {
    readonly channelId: string;
    readonly channelName: string;
    readonly messages: number;
    /** Sum over days of that day's distinct authors in the channel. */
    readonly authorDays: number;
  }[];
};

export type DiscordArchiveSparseDay = {
  readonly day: string;
  readonly messages: number;
  readonly joins: number;
  readonly leaves: number;
};

/** UTC `YYYY-MM-DD` of `endDay` shifted by `offsetDays`. */
export function shiftUtcDay(endDay: string, offsetDays: number): string {
  return new Date(Date.parse(endDay) + offsetDays * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/**
 * Expands sparse archived days to a dense `count`-day series ending at
 * `latestDay`. Archived days with no row are days without activity: the daily
 * replace deletes them, so absence means zero inside the archived range.
 */
export function denseDiscordArchiveDays(
  latestDay: string,
  count: number,
  sparse: readonly DiscordArchiveSparseDay[],
): DiscordArchiveStats["daily"] {
  const byDay = new Map(sparse.map((row) => [row.day, row]));
  return Array.from({ length: count }, (_, index) => {
    const day = shiftUtcDay(latestDay, index - (count - 1));
    return byDay.get(day) ?? { day, messages: 0, joins: 0, leaves: 0 };
  });
}

export function emptyDiscordArchiveStats(
  guildKey: string,
): DiscordArchiveStats {
  return {
    guildKey,
    latestDay: null,
    daily: [],
    activeMembers7d: 0,
    activeMembers30d: 0,
    memberCount: null,
    topChannels: [],
  };
}
