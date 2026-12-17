import { describe, expect, test } from "vitest";
import {
  buildChannelInfo,
  DailyStatsAccumulator,
  type ChannelInfo,
  type StatsMessage,
} from "#shared/discord-archive/analytics/daily-stats.ts";
import type { LedgerDayCounts } from "#shared/discord-archive/analytics/member-ledger.ts";

const GENERAL = "3000000000000000001";
const THREAD = "3000000000000000002";
const GONE = "3000000000000000003";
const ALICE = "2000000000000000001";
const BOB = "2000000000000000002";
const CAROL = "2000000000000000003";
const SNAPSHOT = "00000000-0000-4000-8000-000000000001";

function message(
  authorId: string,
  timestamp: string,
  deletedAt?: string,
): StatsMessage {
  return {
    timestamp,
    author: { id: authorId },
    deletion:
      deletedAt === undefined
        ? null
        : { detectedAt: deletedAt, detectedInSnapshotId: SNAPSHOT },
  };
}

const NO_LEDGER: LedgerDayCounts = {
  joins: new Map(),
  leaves: new Map(),
  memberCount: new Map(),
};

const INFO = new Map<string, ChannelInfo>([
  [GENERAL, { name: "general", parentId: null }],
  [THREAD, { name: "plans", parentId: GENERAL }],
]);

function build(
  accumulator: DailyStatsAccumulator,
  captureDay: string,
  ledger: LedgerDayCounts = NO_LEDGER,
) {
  return accumulator.build({ captureDay, ledger, channelInfo: INFO });
}

describe("daily stats", () => {
  test("counts messages, active authors and new authors per UTC day across channels", () => {
    const accumulator = new DailyStatsAccumulator();
    accumulator.addChannel(GENERAL, [
      message(ALICE, "2026-12-01T10:00:00.000Z"),
      message(ALICE, "2026-12-01T11:00:00.000Z"),
      message(BOB, "2026-12-02T10:00:00.000Z"),
    ]);
    accumulator.addChannel(THREAD, [
      message(ALICE, "2026-12-02T12:00:00.000Z"),
      message(CAROL, "2026-12-02T13:00:00.000Z"),
    ]);
    const stats = build(accumulator, "2026-12-02");
    expect(stats.guildDays).toEqual([
      {
        day: "2026-12-01",
        messages: 2,
        activeAuthors: 1,
        newAuthors: 1,
        joins: 0,
        leaves: 0,
        memberCount: null,
        deletedMessages: 0,
      },
      {
        day: "2026-12-02",
        messages: 3,
        activeAuthors: 3,
        newAuthors: 2,
        joins: 0,
        leaves: 0,
        memberCount: null,
        deletedMessages: 0,
      },
    ]);
    expect(stats.channelDays).toEqual([
      {
        day: "2026-12-01",
        channelId: GENERAL,
        channelName: "general",
        parentId: null,
        messages: 2,
        activeAuthors: 1,
      },
      {
        day: "2026-12-02",
        channelId: GENERAL,
        channelName: "general",
        parentId: null,
        messages: 1,
        activeAuthors: 1,
      },
      {
        day: "2026-12-02",
        channelId: THREAD,
        channelName: "plans",
        parentId: GENERAL,
        messages: 2,
        activeAuthors: 2,
      },
    ]);
    expect(stats.authorDays).toEqual([
      { day: "2026-12-01", authorId: ALICE, messages: 2 },
      { day: "2026-12-02", authorId: ALICE, messages: 1 },
      { day: "2026-12-02", authorId: BOB, messages: 1 },
      { day: "2026-12-02", authorId: CAROL, messages: 1 },
    ]);
  });

  test("excludes deleted messages from every count and reports them on the detection day", () => {
    const accumulator = new DailyStatsAccumulator();
    accumulator.addChannel(GENERAL, [
      message(ALICE, "2026-12-01T10:00:00.000Z"),
      // Bob's only message was deleted: he is neither active nor new.
      message(BOB, "2026-12-01T11:00:00.000Z", "2026-12-03T05:00:00.000Z"),
      message(CAROL, "2026-12-02T11:00:00.000Z", "2026-12-03T05:00:00.000Z"),
      message(ALICE, "2026-12-02T12:00:00.000Z", "2026-12-04T05:00:00.000Z"),
    ]);
    const stats = build(accumulator, "2026-12-04");
    expect(
      stats.guildDays.map((row) => [
        row.day,
        row.messages,
        row.activeAuthors,
        row.newAuthors,
        row.deletedMessages,
      ]),
    ).toEqual([
      ["2026-12-01", 1, 1, 1, 0],
      ["2026-12-02", 0, 0, 0, 0],
      ["2026-12-03", 0, 0, 0, 2],
      ["2026-12-04", 0, 0, 0, 1],
    ]);
    expect(stats.channelDays).toHaveLength(1);
    expect(stats.authorDays).toEqual([
      { day: "2026-12-01", authorId: ALICE, messages: 1 },
    ]);
  });

  test("a new author is the author's first live message, even if an earlier one was deleted", () => {
    const accumulator = new DailyStatsAccumulator();
    accumulator.addChannel(GENERAL, [
      message(ALICE, "2026-12-01T10:00:00.000Z", "2026-12-05T00:00:00.000Z"),
      message(ALICE, "2026-12-03T10:00:00.000Z"),
    ]);
    const stats = build(accumulator, "2026-12-05");
    // The deleted 12-01 message counts nowhere, so history starts at 12-03.
    expect(stats.startDay).toBe("2026-12-03");
    expect(stats.guildDays.map((row) => row.newAuthors)).toEqual([1, 0, 0]);
  });

  test("buckets by UTC day at the boundaries and normalizes offsets", () => {
    const accumulator = new DailyStatsAccumulator();
    accumulator.addChannel(GENERAL, [
      message(ALICE, "2026-12-01T23:59:59.999Z"),
      message(ALICE, "2026-12-02T00:00:00.000Z"),
      // 22:30 on Dec 1 in UTC-5 is 03:30 UTC on Dec 2.
      message(BOB, "2026-12-01T22:30:00.000-05:00"),
    ]);
    const stats = build(accumulator, "2026-12-02");
    expect(stats.guildDays.map((row) => [row.day, row.messages])).toEqual([
      ["2026-12-01", 1],
      ["2026-12-02", 2],
    ]);
  });
});

describe("daily stats ranges and names", () => {
  test("covers every day from the earliest event through the capture day, with zero days", () => {
    const accumulator = new DailyStatsAccumulator();
    accumulator.addChannel(GENERAL, [message(ALICE, "2026-12-01T10:00:00Z")]);
    const stats = build(accumulator, "2026-12-05");
    expect(stats.startDay).toBe("2026-12-01");
    expect(stats.endDay).toBe("2026-12-05");
    expect(stats.guildDays.map((row) => row.day)).toEqual([
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
      "2026-12-05",
    ]);
    expect(stats.guildDays[2]).toMatchObject({ messages: 0, activeAuthors: 0 });
  });

  test("extends past the capture day when messages arrived later in the run", () => {
    const accumulator = new DailyStatsAccumulator();
    accumulator.addChannel(GENERAL, [message(ALICE, "2026-12-02T00:10:00Z")]);
    expect(build(accumulator, "2026-12-01")).toMatchObject({
      startDay: "2026-12-02",
      endDay: "2026-12-02",
    });
    expect(build(accumulator, "2026-12-01").guildDays).toHaveLength(1);
  });

  test("starts at the earliest ledger event and merges joins, leaves and member counts", () => {
    const accumulator = new DailyStatsAccumulator();
    accumulator.addChannel(GENERAL, [message(ALICE, "2026-12-03T10:00:00Z")]);
    const stats = build(accumulator, "2026-12-04", {
      joins: new Map([
        ["2026-12-01", 4],
        ["2026-12-03", 1],
      ]),
      leaves: new Map([["2026-12-04", 2]]),
      memberCount: new Map([["2026-12-04", 120]]),
    });
    expect(
      stats.guildDays.map((row) => [
        row.day,
        row.joins,
        row.leaves,
        row.memberCount,
      ]),
    ).toEqual([
      ["2026-12-01", 4, 0, null],
      ["2026-12-02", 0, 0, null],
      ["2026-12-03", 1, 0, null],
      ["2026-12-04", 0, 2, 120],
    ]);
  });

  test("yields a single zero day when nothing was ever observed", () => {
    const stats = build(new DailyStatsAccumulator(), "2026-12-01");
    expect(stats.guildDays).toHaveLength(1);
    expect(stats.channelDays).toEqual([]);
  });

  test("names channels from the inventory, uses the ID for a deleted channel and reports it", () => {
    const accumulator = new DailyStatsAccumulator();
    accumulator.addChannel(GONE, [message(ALICE, "2026-12-01T10:00:00Z")]);
    accumulator.addChannel(THREAD, [message(ALICE, "2026-12-01T10:00:00Z")]);
    const stats = build(accumulator, "2026-12-01");
    expect(stats.channelDays).toEqual([
      {
        day: "2026-12-01",
        channelId: THREAD,
        channelName: "plans",
        parentId: GENERAL,
        messages: 1,
        activeAuthors: 1,
      },
      {
        day: "2026-12-01",
        channelId: GONE,
        channelName: GONE,
        parentId: null,
        messages: 1,
        activeAuthors: 1,
      },
    ]);
    expect(stats.unnamedChannelIds).toEqual([GONE]);
  });

  test("buildChannelInfo takes thread names from the inventory and current names from the structure", () => {
    const info = buildChannelInfo({
      inventory: [
        { channelId: GENERAL, name: "old-general", parentId: null },
        { channelId: THREAD, name: "plans", parentId: GENERAL },
      ],
      structureChannels: [
        { id: GENERAL, name: "general", parent_id: "3000000000000000009" },
        { id: GONE },
      ],
    });
    expect(info.get(GENERAL)).toEqual({
      name: "general",
      parentId: "3000000000000000009",
    });
    expect(info.get(THREAD)).toEqual({ name: "plans", parentId: GENERAL });
    expect(info.has(GONE)).toBe(false);
  });
});
