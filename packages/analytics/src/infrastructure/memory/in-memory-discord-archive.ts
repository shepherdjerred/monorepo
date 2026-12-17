import type {
  DiscordArchiveAuthorDayInput,
  DiscordArchiveChannelDayInput,
  DiscordArchiveDailyStatsSyncPayload,
  DiscordArchiveDailyStatsSyncResult,
  DiscordArchiveGuildDayInput,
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

export type StoredDiscordMember = {
  readonly guildKey: string;
  readonly userId: string;
  readonly username: string;
  readonly globalName: string | null;
  readonly bot: boolean;
  readonly joinedAt: string | null;
  readonly leftAt: string | null;
  readonly roleIds: readonly string[];
  readonly lastSeenSnapshotId: string;
};

export type InMemoryDiscordArchive = {
  readonly guildDays: Map<
    string,
    DiscordArchiveGuildDayInput & { guildKey: string }
  >;
  readonly channelDays: Map<
    string,
    DiscordArchiveChannelDayInput & { guildKey: string }
  >;
  readonly authorDays: Map<
    string,
    DiscordArchiveAuthorDayInput & { guildKey: string }
  >;
  readonly members: Map<string, StoredDiscordMember>;
};

export function createInMemoryDiscordArchive(): InMemoryDiscordArchive {
  return {
    guildDays: new Map(),
    channelDays: new Map(),
    authorDays: new Map(),
    members: new Map(),
  };
}

function inRange(
  guildKey: string,
  row: { readonly guildKey: string; readonly day: string },
  payload: DiscordArchiveDailyStatsSyncPayload,
): boolean {
  return (
    row.guildKey === guildKey &&
    row.day >= payload.rangeStartDay &&
    row.day <= payload.rangeEndDay
  );
}

export function inMemoryReplaceDiscordArchiveDailyStats(
  archive: InMemoryDiscordArchive,
  payload: DiscordArchiveDailyStatsSyncPayload,
): DiscordArchiveDailyStatsSyncResult {
  const { guildKey } = payload;
  for (const map of [
    archive.guildDays,
    archive.channelDays,
    archive.authorDays,
  ] as const) {
    for (const [key, row] of map) {
      if (inRange(guildKey, row, payload)) map.delete(key);
    }
  }
  for (const row of payload.guildDays) {
    archive.guildDays.set(`${guildKey}\u0000${row.day}`, { ...row, guildKey });
  }
  for (const row of payload.channelDays) {
    archive.channelDays.set(
      `${guildKey}\u0000${row.day}\u0000${row.channelId}`,
      {
        ...row,
        guildKey,
      },
    );
  }
  for (const row of payload.authorDays) {
    archive.authorDays.set(`${guildKey}\u0000${row.day}\u0000${row.authorId}`, {
      ...row,
      guildKey,
    });
  }
  return {
    days: discordArchiveRangeDays(payload.rangeStartDay, payload.rangeEndDay),
    guildRows: payload.guildDays.length,
    channelRows: payload.channelDays.length,
    authorRows: payload.authorDays.length,
  };
}

export function inMemoryUpsertDiscordArchiveMembers(
  archive: InMemoryDiscordArchive,
  payload: DiscordArchiveMembersSyncPayload,
): DiscordArchiveMembersSyncResult {
  const { guildKey, snapshotId } = payload;
  for (const member of payload.members) {
    const key = `${guildKey}\u0000${member.userId}`;
    const existing = archive.members.get(key);
    archive.members.set(key, {
      guildKey,
      userId: member.userId,
      username: member.username,
      globalName: member.globalName,
      bot: member.bot,
      joinedAt: member.joinedAt ?? existing?.joinedAt ?? null,
      leftAt: null,
      roleIds: member.roleIds,
      lastSeenSnapshotId: snapshotId,
    });
  }
  let markedLeft = 0;
  if (payload.final) {
    for (const [key, member] of archive.members) {
      if (
        member.guildKey === guildKey &&
        member.lastSeenSnapshotId !== snapshotId &&
        member.leftAt === null
      ) {
        archive.members.set(key, { ...member, leftAt: payload.capturedAt });
        markedLeft += 1;
      }
    }
  }
  return { upserted: payload.members.length, markedLeft };
}

type ChannelAccumulator = {
  channelName: string;
  nameDay: string;
  messages: number;
  authorDays: number;
};

function activeAuthorCounts(
  archive: InMemoryDiscordArchive,
  guildKey: string,
  latestDay: string,
): { readonly active7d: number; readonly active30d: number } {
  const [shortWindow, longWindow] = DISCORD_ARCHIVE_ACTIVE_WINDOWS;
  const shortStart = shiftUtcDay(latestDay, -(shortWindow - 1));
  const longStart = shiftUtcDay(latestDay, -(longWindow - 1));
  const shortAuthors = new Set<string>();
  const longAuthors = new Set<string>();
  for (const row of archive.authorDays.values()) {
    if (row.guildKey !== guildKey || row.day > latestDay) continue;
    if (row.day >= longStart) longAuthors.add(row.authorId);
    if (row.day >= shortStart) shortAuthors.add(row.authorId);
  }
  return { active7d: shortAuthors.size, active30d: longAuthors.size };
}

function topChannels(
  archive: InMemoryDiscordArchive,
  guildKey: string,
  latestDay: string,
): DiscordArchiveStats["topChannels"] {
  const channelStart = shiftUtcDay(
    latestDay,
    -(DISCORD_ARCHIVE_TOP_CHANNEL_DAYS - 1),
  );
  const channels = new Map<string, ChannelAccumulator>();
  for (const row of archive.channelDays.values()) {
    if (row.guildKey !== guildKey) continue;
    if (row.day < channelStart || row.day > latestDay) continue;
    const entry = channels.get(row.channelId) ?? {
      channelName: row.channelName,
      nameDay: row.day,
      messages: 0,
      authorDays: 0,
    };
    if (row.day >= entry.nameDay) {
      entry.channelName = row.channelName;
      entry.nameDay = row.day;
    }
    entry.messages += row.messages;
    entry.authorDays += row.activeAuthors;
    channels.set(row.channelId, entry);
  }
  return [...channels.entries()]
    .map(([channelId, entry]) => ({
      channelId,
      channelName: entry.channelName,
      messages: entry.messages,
      authorDays: entry.authorDays,
    }))
    .sort(
      (a, b) =>
        b.messages - a.messages || a.channelId.localeCompare(b.channelId),
    )
    .slice(0, 10);
}

export function inMemoryDiscordArchiveStats(
  archive: InMemoryDiscordArchive,
  guildKey: string,
): DiscordArchiveStats {
  const guildDays = [...archive.guildDays.values()]
    .filter((row) => row.guildKey === guildKey)
    .sort((a, b) => a.day.localeCompare(b.day));
  const latest = guildDays.at(-1);
  if (latest === undefined) return emptyDiscordArchiveStats(guildKey);
  const latestDay = latest.day;
  const trendStart = shiftUtcDay(latestDay, -(DISCORD_ARCHIVE_TREND_DAYS - 1));
  const counted = guildDays.flatMap((row) =>
    row.memberCount === null ? [] : [{ day: row.day, count: row.memberCount }],
  );
  const active = activeAuthorCounts(archive, guildKey, latestDay);
  return {
    guildKey,
    latestDay,
    daily: denseDiscordArchiveDays(
      latestDay,
      DISCORD_ARCHIVE_TREND_DAYS,
      guildDays
        .filter((row) => row.day >= trendStart)
        .map((row) => ({
          day: row.day,
          messages: row.messages,
          joins: row.joins,
          leaves: row.leaves,
        })),
    ),
    activeMembers7d: active.active7d,
    activeMembers30d: active.active30d,
    memberCount: counted.at(-1) ?? null,
    topChannels: topChannels(archive, guildKey, latestDay),
  };
}
