import type { DashboardTile } from "#shared/dashboards.ts";
import {
  DISCORD_ARCHIVE_TOP_CHANNEL_DAYS,
  DISCORD_ARCHIVE_TREND_DAYS,
  type DiscordArchiveStats,
} from "./discord-archive-stats.ts";

function sum(values: readonly number[]): number {
  return values.reduce((acc, value) => acc + value, 0);
}

/** The Storm (ts-mc) Discord guild, as keyed by the daily archive sync. */
export const STORM_DISCORD_GUILD_KEY = "tsmc";

/**
 * Tiles from the daily Discord archive aggregates. Windows are fixed UTC-day
 * windows ending at the latest archived day, independent of the dashboard
 * window selector. Before the first archive sync the tiles render empty.
 */
export function buildStormDiscordArchiveTiles(
  stats: DiscordArchiveStats,
): DashboardTile[] {
  const buckets = stats.daily.map((row) => row.day);
  const messages = stats.daily.map((row) => row.messages);
  const joins = stats.daily.map((row) => row.joins);
  const leaves = stats.daily.map((row) => row.leaves);
  const endText =
    stats.latestDay === null
      ? "no archive synced yet"
      : `ending ${stats.latestDay}`;
  const windowText = `${String(DISCORD_ARCHIVE_TREND_DAYS)} UTC days, ${endText}`;
  return [
    {
      id: "discord_members",
      title: "Discord community: members and active chatters",
      description: `Current members from the latest guild snapshot${stats.memberCount === null ? " (none yet)" : ` (${stats.memberCount.day})`}; active members are distinct authors in the 7 and 30 UTC days ${endText}.`,
      kind: "stat",
      items: [
        ...(stats.memberCount === null
          ? []
          : [{ label: "Members", value: stats.memberCount.count }]),
        { label: "Active Members (7d)", value: stats.activeMembers7d },
        { label: "Active Members (30d)", value: stats.activeMembers30d },
      ],
    },
    {
      id: "discord_messages",
      title: "Discord messages per day",
      description: `Messages posted per UTC day, ${windowText}.`,
      kind: "trend",
      display: "bar",
      data: {
        interval: "day",
        buckets,
        series: [
          {
            label: "Messages",
            event: null,
            breakdownValue: "messages",
            values: messages,
            total: sum(messages),
          },
        ],
      },
    },
    {
      id: "discord_joins_leaves",
      title: "Discord joins and leaves per day",
      description: `Members joining and leaving per UTC day, ${windowText}.`,
      kind: "trend",
      display: "line",
      data: {
        interval: "day",
        buckets,
        series: [
          {
            label: "Joins",
            event: null,
            breakdownValue: "joins",
            values: joins,
            total: sum(joins),
          },
          {
            label: "Leaves",
            event: null,
            breakdownValue: "leaves",
            values: leaves,
            total: sum(leaves),
          },
        ],
      },
    },
    {
      id: "discord_top_channels",
      title: "Discord top channels",
      description: `Busiest channels over the ${String(DISCORD_ARCHIVE_TOP_CHANNEL_DAYS)} UTC days, ${endText}. Author days sums each day's distinct authors.`,
      kind: "table",
      columns: ["channel", "messages", "author_days"],
      rows: stats.topChannels.map((channel) => ({
        channel: `#${channel.channelName}`,
        messages: channel.messages,
        author_days: channel.authorDays,
      })),
    },
  ];
}
