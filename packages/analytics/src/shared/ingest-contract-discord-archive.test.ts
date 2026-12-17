import { describe, expect, it } from "vitest";
import {
  DiscordArchiveDailyStatsSyncPayloadSchema,
  DiscordArchiveMembersSyncPayloadSchema,
} from "./ingest-contract.ts";

const SNAPSHOT_ID = "6f1c2f6e-8d3a-4a9a-9c71-3f0f4d1c2b10";

function dailyPayload(overrides: Record<string, unknown> = {}) {
  return {
    guildKey: "tsmc",
    guildId: "1043751242649829436",
    snapshotId: SNAPSHOT_ID,
    rangeStartDay: "2026-12-01",
    rangeEndDay: "2026-12-03",
    guildDays: [
      {
        day: "2026-12-01",
        messages: 10,
        activeAuthors: 3,
        newAuthors: 1,
        joins: 2,
        leaves: 1,
        memberCount: null,
        deletedMessages: 0,
      },
    ],
    channelDays: [
      {
        day: "2026-12-02",
        channelId: "100000000000000001",
        channelName: "general",
        parentId: null,
        messages: 4,
        activeAuthors: 2,
      },
    ],
    authorDays: [
      { day: "2026-12-03", authorId: "200000000000000001", messages: 2 },
    ],
    ...overrides,
  };
}

describe("DiscordArchiveDailyStatsSyncPayloadSchema", () => {
  it("accepts a valid payload", () => {
    expect(
      DiscordArchiveDailyStatsSyncPayloadSchema.safeParse(dailyPayload())
        .success,
    ).toBe(true);
  });

  it.each([
    ["unknown field", dailyPayload({ extra: true })],
    ["non-snowflake guild id", dailyPayload({ guildId: "guild" })],
    ["non-uuid snapshot", dailyPayload({ snapshotId: "abc" })],
    ["invalid calendar day", dailyPayload({ rangeEndDay: "2026-02-31" })],
    ["inverted range", dailyPayload({ rangeStartDay: "2026-12-04" })],
    ["range longer than 31 days", dailyPayload({ rangeEndDay: "2027-01-31" })],
    [
      "guild day outside the range",
      dailyPayload({
        guildDays: [
          {
            day: "2026-12-09",
            messages: 1,
            activeAuthors: 1,
            newAuthors: 0,
            joins: 0,
            leaves: 0,
            memberCount: 5,
            deletedMessages: 0,
          },
        ],
      }),
    ],
    [
      "duplicate author day",
      dailyPayload({
        authorDays: [
          { day: "2026-12-03", authorId: "200000000000000001", messages: 2 },
          { day: "2026-12-03", authorId: "200000000000000001", messages: 3 },
        ],
      }),
    ],
    [
      "negative count",
      dailyPayload({
        authorDays: [
          { day: "2026-12-03", authorId: "200000000000000001", messages: -1 },
        ],
      }),
    ],
  ])("rejects %s", (_name, payload) => {
    expect(
      DiscordArchiveDailyStatsSyncPayloadSchema.safeParse(payload).success,
    ).toBe(false);
  });
});

describe("DiscordArchiveMembersSyncPayloadSchema", () => {
  const member = {
    userId: "300000000000000001",
    username: "alex",
    globalName: null,
    bot: false,
    joinedAt: "2026-01-02T03:04:05.000Z",
    roleIds: ["400000000000000001"],
  };
  const base = {
    guildKey: "tsmc",
    guildId: "1043751242649829436",
    snapshotId: SNAPSHOT_ID,
    capturedAt: "2026-12-16T04:00:00.000Z",
    members: [member],
    final: false,
  };

  it("accepts a valid chunk", () => {
    expect(DiscordArchiveMembersSyncPayloadSchema.safeParse(base).success).toBe(
      true,
    );
  });

  it("rejects duplicate members, oversized chunks, and unknown fields", () => {
    expect(
      DiscordArchiveMembersSyncPayloadSchema.safeParse({
        ...base,
        members: [member, member],
      }).success,
    ).toBe(false);
    expect(
      DiscordArchiveMembersSyncPayloadSchema.safeParse({
        ...base,
        members: Array.from({ length: 1001 }, (_, index) => ({
          ...member,
          userId: String(300_000_000_000_000_000n + BigInt(index)),
        })),
      }).success,
    ).toBe(false);
    expect(
      DiscordArchiveMembersSyncPayloadSchema.safeParse({ ...base, extra: 1 })
        .success,
    ).toBe(false);
    expect(
      DiscordArchiveMembersSyncPayloadSchema.safeParse({
        ...base,
        members: [{ ...member, roleIds: ["not-a-snowflake"] }],
      }).success,
    ).toBe(false);
  });
});
