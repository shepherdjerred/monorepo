import {
  DISCORD_ARCHIVE_MAX_AUTHOR_DAYS,
  DISCORD_ARCHIVE_MAX_CHANNEL_DAYS,
  DISCORD_ARCHIVE_MAX_MEMBERS_PER_CHUNK,
  DISCORD_ARCHIVE_MAX_RANGE_DAYS,
} from "@shepherdjerred/analytics/shared/ingest-contract.ts";
import { describe, expect, test } from "vitest";
import {
  addDays,
  type DailyStats,
} from "#shared/discord-archive/analytics/daily-stats.ts";
import {
  planDailyStatsChunks,
  planMemberChunks,
} from "#shared/discord-archive/analytics/stats-chunks.ts";

function statsFor(input: {
  days: number;
  channelRowsPerDay?: (dayIndex: number) => number;
  authorRowsPerDay?: (dayIndex: number) => number;
}): DailyStats {
  const startDay = "2026-01-01";
  const stats: DailyStats = {
    startDay,
    endDay: addDays(startDay, input.days - 1),
    guildDays: [],
    channelDays: [],
    authorDays: [],
    unnamedChannelIds: [],
  };
  for (let index = 0; index < input.days; index += 1) {
    const day = addDays(startDay, index);
    stats.guildDays.push({
      day,
      messages: 0,
      activeAuthors: 0,
      newAuthors: 0,
      joins: 0,
      leaves: 0,
      memberCount: null,
      deletedMessages: 0,
    });
    for (let row = 0; row < (input.channelRowsPerDay?.(index) ?? 0); row += 1) {
      stats.channelDays.push({
        day,
        channelId: String(3_000_000_000_000_000_000n + BigInt(row)),
        channelName: "c",
        parentId: null,
        messages: 1,
        activeAuthors: 1,
      });
    }
    for (let row = 0; row < (input.authorRowsPerDay?.(index) ?? 0); row += 1) {
      stats.authorDays.push({
        day,
        authorId: String(2_000_000_000_000_000_000n + BigInt(row)),
        messages: 1,
      });
    }
  }
  return stats;
}

describe("daily stats chunks", () => {
  test("splits a long history into consecutive ranges of at most 31 days covering every day once", () => {
    const chunks = planDailyStatsChunks(statsFor({ days: 70 }));
    expect(chunks.map((chunk) => chunk.guildDays.length)).toEqual([31, 31, 8]);
    expect(chunks[0]?.rangeStartDay).toBe("2026-01-01");
    expect(chunks[0]?.rangeEndDay).toBe("2026-01-31");
    expect(chunks[1]?.rangeStartDay).toBe("2026-02-01");
    expect(chunks.at(-1)?.rangeEndDay).toBe("2026-03-11");
    for (const chunk of chunks) {
      expect(chunk.guildDays.length).toBeLessThanOrEqual(
        DISCORD_ARCHIVE_MAX_RANGE_DAYS,
      );
      expect(chunk.guildDays[0]?.day).toBe(chunk.rangeStartDay);
      expect(chunk.guildDays.at(-1)?.day).toBe(chunk.rangeEndDay);
    }
  });

  test("shrinks a range when channel or author rows would exceed the caps", () => {
    const channelHeavy = planDailyStatsChunks(
      statsFor({ days: 10, channelRowsPerDay: () => 3000 }),
    );
    expect(channelHeavy.map((chunk) => chunk.guildDays.length)).toEqual([
      3, 3, 3, 1,
    ]);
    const authorHeavy = planDailyStatsChunks(
      statsFor({ days: 7, authorRowsPerDay: () => 10_000 }),
    );
    expect(authorHeavy.map((chunk) => chunk.guildDays.length)).toEqual([
      2, 2, 2, 1,
    ]);
    for (const chunk of [...channelHeavy, ...authorHeavy]) {
      expect(chunk.channelDays.length).toBeLessThanOrEqual(
        DISCORD_ARCHIVE_MAX_CHANNEL_DAYS,
      );
      expect(chunk.authorDays.length).toBeLessThanOrEqual(
        DISCORD_ARCHIVE_MAX_AUTHOR_DAYS,
      );
    }
  });

  test("keeps every row exactly once and inside its chunk's range", () => {
    const stats = statsFor({
      days: 45,
      channelRowsPerDay: (index) => (index % 5) * 1000,
      authorRowsPerDay: (index) => (index % 4) * 4000,
    });
    const chunks = planDailyStatsChunks(stats);
    expect(chunks.flatMap((chunk) => chunk.guildDays)).toEqual(stats.guildDays);
    expect(chunks.flatMap((chunk) => chunk.channelDays)).toEqual(
      stats.channelDays,
    );
    expect(chunks.flatMap((chunk) => chunk.authorDays)).toEqual(
      stats.authorDays,
    );
    for (const chunk of chunks) {
      for (const row of [...chunk.channelDays, ...chunk.authorDays]) {
        expect(row.day >= chunk.rangeStartDay).toBe(true);
        expect(row.day <= chunk.rangeEndDay).toBe(true);
      }
    }
  });

  test("is deterministic", () => {
    const stats = statsFor({
      days: 40,
      channelRowsPerDay: () => 800,
      authorRowsPerDay: () => 2000,
    });
    expect(planDailyStatsChunks(stats)).toEqual(planDailyStatsChunks(stats));
  });

  test("fails loudly when a single day alone exceeds a row cap", () => {
    expect(() =>
      planDailyStatsChunks(
        statsFor({
          days: 2,
          authorRowsPerDay: () => DISCORD_ARCHIVE_MAX_AUTHOR_DAYS + 1,
        }),
      ),
    ).toThrow(/over the ingest limits/u);
  });
});

describe("member chunks", () => {
  test("marks only the last chunk final", () => {
    const members = Array.from(
      { length: DISCORD_ARCHIVE_MAX_MEMBERS_PER_CHUNK * 2 + 1 },
      (_unused, index) => index,
    );
    const chunks = planMemberChunks(members);
    expect(chunks.map((chunk) => chunk.members.length)).toEqual([
      1000, 1000, 1,
    ]);
    expect(chunks.map((chunk) => chunk.final)).toEqual([false, false, true]);
    expect(chunks.flatMap((chunk) => chunk.members)).toEqual(members);
  });

  test("sends exactly one final chunk for a list that fits, or an empty one", () => {
    expect(planMemberChunks([1, 2, 3])).toEqual([
      { members: [1, 2, 3], final: true },
    ]);
    expect(
      planMemberChunks(Array.from({ length: 1000 }, (_unused, i) => i)),
    ).toHaveLength(1);
    expect(planMemberChunks([])).toEqual([{ members: [], final: true }]);
  });
});
