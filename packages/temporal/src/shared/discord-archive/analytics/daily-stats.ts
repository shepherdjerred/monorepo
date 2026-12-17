import type {
  DiscordArchiveAuthorDayInput,
  DiscordArchiveChannelDayInput,
  DiscordArchiveGuildDayInput,
} from "@shepherdjerred/analytics/shared/ingest-contract.ts";
import { compareSnowflakes } from "#shared/discord-archive/discord-archive-projection.ts";
import type { CurrentMessage } from "#shared/discord-archive/discord-archive-schemas.ts";
import {
  utcDay,
  type LedgerDayCounts,
} from "#shared/discord-archive/analytics/member-ledger.ts";

/** The fields of a projection row the statistics read. */
export type StatsMessage = Pick<CurrentMessage, "timestamp" | "deletion"> & {
  author: Pick<CurrentMessage["author"], "id">;
};

export type ChannelInfo = { name: string; parentId: string | null };

export type DailyStats = {
  /** First and last UTC day covered; every day between has a guild row. */
  startDay: string;
  endDay: string;
  guildDays: DiscordArchiveGuildDayInput[];
  channelDays: DiscordArchiveChannelDayInput[];
  authorDays: DiscordArchiveAuthorDayInput[];
  /** Channels with live messages that no channel inventory names. */
  unnamedChannelIds: string[];
};

type ChannelDayRow = {
  day: string;
  channelId: string;
  messages: number;
  activeAuthors: number;
};

const DAY_MS = 24 * 60 * 60 * 1000;

export function addDays(day: string, days: number): string {
  return new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);
}

function increment(map: Map<string, number>, key: string, by = 1): void {
  map.set(key, (map.get(key) ?? 0) + by);
}

function compareRows(
  left: { day: string; id: string },
  right: { day: string; id: string },
): number {
  return left.day === right.day
    ? compareSnowflakes(left.id, right.id)
    : left.day.localeCompare(right.day);
}

/**
 * Streams projection rows one channel at a time into compact per-day
 * aggregates, so full history never has to be held as messages.
 *
 * Tombstoned (deleted) messages are excluded from every message, author and
 * channel count; they only contribute to `deletedMessages` on the UTC day
 * their deletion was detected.
 */
export class DailyStatsAccumulator {
  private readonly channelRows: ChannelDayRow[] = [];
  /** day -> author -> live message count, across channels. */
  private readonly authorDays = new Map<string, Map<string, number>>();
  private readonly firstDayByAuthor = new Map<string, string>();
  private readonly deletedByDay = new Map<string, number>();
  private readonly channelsWithMessages = new Set<string>();

  public addChannel(channelId: string, messages: Iterable<StatsMessage>): void {
    const days = new Map<string, Map<string, number>>();
    for (const message of messages) {
      if (message.deletion !== null) {
        increment(this.deletedByDay, utcDay(message.deletion.detectedAt));
        continue;
      }
      const day = utcDay(message.timestamp);
      const authorId = message.author.id;
      const channelDay = days.get(day) ?? new Map<string, number>();
      days.set(day, channelDay);
      increment(channelDay, authorId);
      const guildDay = this.authorDays.get(day) ?? new Map<string, number>();
      this.authorDays.set(day, guildDay);
      increment(guildDay, authorId);
      const first = this.firstDayByAuthor.get(authorId);
      if (first === undefined || day < first) {
        this.firstDayByAuthor.set(authorId, day);
      }
    }
    for (const [day, authors] of days) {
      this.channelsWithMessages.add(channelId);
      this.channelRows.push({
        day,
        channelId,
        messages: [...authors.values()].reduce((sum, n) => sum + n, 0),
        activeAuthors: authors.size,
      });
    }
  }

  /**
   * Builds every row from the earliest observed day through `captureDay`
   * (extended to the last day any message was observed on), including zero
   * days. `ledger` supplies joins, leaves and the recorded member counts.
   */
  public build(input: {
    captureDay: string;
    ledger: LedgerDayCounts;
    channelInfo: ReadonlyMap<string, ChannelInfo>;
  }): DailyStats {
    const observed = [
      ...this.authorDays.keys(),
      ...this.deletedByDay.keys(),
      ...input.ledger.joins.keys(),
      ...input.ledger.leaves.keys(),
      ...input.ledger.memberCount.keys(),
    ].toSorted();
    const startDay = observed[0] ?? input.captureDay;
    const endDay = [input.captureDay, ...observed].toSorted().at(-1);
    if (endDay === undefined) {
      throw new Error("daily stats range is empty");
    }

    const newAuthorsByDay = new Map<string, number>();
    for (const day of this.firstDayByAuthor.values()) {
      increment(newAuthorsByDay, day);
    }

    const guildDays: DiscordArchiveGuildDayInput[] = [];
    for (let day = startDay; day <= endDay; day = addDays(day, 1)) {
      const authors = this.authorDays.get(day);
      guildDays.push({
        day,
        messages: [...(authors?.values() ?? [])].reduce((s, n) => s + n, 0),
        activeAuthors: authors?.size ?? 0,
        newAuthors: newAuthorsByDay.get(day) ?? 0,
        joins: input.ledger.joins.get(day) ?? 0,
        leaves: input.ledger.leaves.get(day) ?? 0,
        memberCount: input.ledger.memberCount.get(day) ?? null,
        deletedMessages: this.deletedByDay.get(day) ?? 0,
      });
    }

    const unnamedChannelIds: string[] = [];
    for (const channelId of this.channelsWithMessages) {
      if (!input.channelInfo.has(channelId)) {
        unnamedChannelIds.push(channelId);
      }
    }
    const channelDays = this.channelRows
      .map((row): DiscordArchiveChannelDayInput => {
        // A deleted channel or an archived thread missing from every
        // inventory has no recoverable name; its ID is a stable, unique label.
        const info = input.channelInfo.get(row.channelId);
        return {
          day: row.day,
          channelId: row.channelId,
          channelName: info?.name ?? row.channelId,
          parentId: info?.parentId ?? null,
          messages: row.messages,
          activeAuthors: row.activeAuthors,
        };
      })
      .toSorted((left, right) =>
        compareRows(
          { day: left.day, id: left.channelId },
          { day: right.day, id: right.channelId },
        ),
      );
    const authorDays: DiscordArchiveAuthorDayInput[] = [];
    for (const [day, authors] of this.authorDays) {
      for (const [authorId, messages] of authors) {
        authorDays.push({ day, authorId, messages });
      }
    }
    authorDays.sort((left, right) =>
      compareRows(
        { day: left.day, id: left.authorId },
        { day: right.day, id: right.authorId },
      ),
    );
    return {
      startDay,
      endDay,
      guildDays,
      channelDays,
      authorDays,
      unnamedChannelIds: unnamedChannelIds.toSorted(compareSnowflakes),
    };
  }
}

/**
 * Channel names and parents by channel ID. Inventory entries cover every
 * captured channel including threads; the structure snapshot's channel list
 * is newer for non-thread channels, so it takes precedence.
 */
export function buildChannelInfo(input: {
  inventory: readonly {
    channelId: string;
    name: string;
    parentId: string | null;
  }[];
  structureChannels: readonly {
    id: string;
    name?: string | undefined;
    parent_id?: string | null | undefined;
  }[];
}): Map<string, ChannelInfo> {
  const info = new Map<string, ChannelInfo>();
  for (const entry of input.inventory) {
    if (entry.name !== "") {
      info.set(entry.channelId, { name: entry.name, parentId: entry.parentId });
    }
  }
  for (const channel of input.structureChannels) {
    if (channel.name !== undefined && channel.name !== "") {
      info.set(channel.id, {
        name: channel.name,
        parentId: channel.parent_id ?? null,
      });
    }
  }
  return info;
}
