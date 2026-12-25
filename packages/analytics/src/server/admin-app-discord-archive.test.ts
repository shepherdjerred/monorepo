import { describe, expect, it } from "vitest";
import { createInMemoryAnalyticsRepository } from "#infrastructure/memory/in-memory-repository.ts";
import { createAdminServer } from "./admin-app.ts";

const TOKEN = "test-internal-bearer";
const SNAPSHOT_A = "6f1c2f6e-8d3a-4a9a-9c71-3f0f4d1c2b10";
const SNAPSHOT_B = "0b3a8f7e-5a47-4a35-8f4e-6d2b1d4f9c11";
const GENERAL = "100000000000000001";
const TRADING = "100000000000000002";
const alice = "200000000000000001";
const bob = "200000000000000002";

function guildDay(day: string, overrides: Record<string, unknown> = {}) {
  return {
    day,
    messages: 0,
    activeAuthors: 0,
    newAuthors: 0,
    joins: 0,
    leaves: 0,
    memberCount: null,
    deletedMessages: 0,
    ...overrides,
  };
}

function dailyBody(overrides: Record<string, unknown> = {}) {
  return {
    guildKey: "tsmc",
    guildId: "1043751242649829436",
    snapshotId: SNAPSHOT_A,
    rangeStartDay: "2026-12-01",
    rangeEndDay: "2026-12-10",
    guildDays: [
      guildDay("2026-12-09", {
        messages: 30,
        activeAuthors: 2,
        joins: 3,
        leaves: 1,
      }),
      guildDay("2026-12-10", {
        messages: 12,
        activeAuthors: 1,
        joins: 1,
        leaves: 2,
        memberCount: 640,
      }),
    ],
    channelDays: [
      {
        day: "2026-12-09",
        channelId: GENERAL,
        channelName: "general",
        parentId: null,
        messages: 20,
        activeAuthors: 2,
      },
      {
        day: "2026-12-10",
        channelId: GENERAL,
        channelName: "general-chat",
        parentId: null,
        messages: 5,
        activeAuthors: 1,
      },
      {
        day: "2026-12-09",
        channelId: TRADING,
        channelName: "trading",
        parentId: null,
        messages: 10,
        activeAuthors: 1,
      },
    ],
    authorDays: [
      { day: "2026-12-09", authorId: alice, messages: 20 },
      { day: "2026-12-09", authorId: bob, messages: 10 },
      { day: "2026-12-10", authorId: alice, messages: 12 },
    ],
    ...overrides,
  };
}

const member = (userId: string, overrides: Record<string, unknown> = {}) => ({
  userId,
  username: `user${userId.slice(-2)}`,
  globalName: null,
  bot: false,
  joinedAt: "2026-01-02T03:04:05.000Z",
  roleIds: [],
  ...overrides,
});

const membersBody = (overrides: Record<string, unknown>) => ({
  guildKey: "tsmc",
  guildId: "1043751242649829436",
  snapshotId: SNAPSHOT_A,
  capturedAt: "2026-12-16T04:00:00.000Z",
  members: [member(alice), member(bob)],
  final: true,
  ...overrides,
});

function setup() {
  const repo = createInMemoryAnalyticsRepository();
  const server = createAdminServer({
    consoleCaptureEnabled: () => Promise.resolve(true),
    repo,
    internalToken: TOKEN,
  });
  const post = (path: string, body: unknown, token: string | null = TOKEN) =>
    server.app.request(`/api/v1/internal/${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token === null ? {} : { Authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(body),
    });
  return { repo, post };
}

describe("discord archive daily stats route", () => {
  it("requires the internal bearer token", async () => {
    const { post } = setup();
    const noToken = await post(
      "discord-archive-daily-stats",
      dailyBody(),
      null,
    );
    expect(noToken.status).toBe(401);
    const wrongToken = await post(
      "discord-archive-daily-stats",
      dailyBody(),
      "wrong",
    );
    expect(wrongToken.status).toBe(401);
  });

  it("returns typed 400s for invalid payloads", async () => {
    const { post } = setup();
    const outOfRange = await post(
      "discord-archive-daily-stats",
      dailyBody({ rangeEndDay: "2026-12-09" }),
    );
    expect(outOfRange.status).toBe(400);
    expect(await outOfRange.json()).toMatchObject({
      error: "validation_failed",
    });
    const unknownField = await post(
      "discord-archive-daily-stats",
      dailyBody({ extra: 1 }),
    );
    expect(unknownField.status).toBe(400);
  });

  it("replaces the range idempotently, clears emptied days, and feeds the storm-product tiles", async () => {
    const { repo, post } = setup();
    const first = await post("discord-archive-daily-stats", dailyBody());
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({
      days: 10,
      guildRows: 2,
      channelRows: 3,
      authorRows: 3,
    });
    const replay = await post("discord-archive-daily-stats", dailyBody());
    expect(await replay.json()).toEqual({
      days: 10,
      guildRows: 2,
      channelRows: 3,
      authorRows: 3,
    });

    const stats = await repo.getDiscordArchiveStats("tsmc");
    expect(stats.latestDay).toBe("2026-12-10");
    expect(stats.daily).toHaveLength(90);
    expect(stats.daily.at(-1)).toEqual({
      day: "2026-12-10",
      messages: 12,
      joins: 1,
      leaves: 2,
    });
    expect(stats.daily.at(-2)?.messages).toBe(30);
    expect(stats.daily.at(-3)?.messages).toBe(0);
    expect(stats.activeMembers7d).toBe(2);
    expect(stats.memberCount).toEqual({ day: "2026-12-10", count: 640 });
    expect(stats.topChannels).toEqual([
      {
        channelId: GENERAL,
        channelName: "general-chat",
        messages: 25,
        authorDays: 3,
      },
      {
        channelId: TRADING,
        channelName: "trading",
        messages: 10,
        authorDays: 1,
      },
    ]);

    const dashboard = await repo.getDashboard(
      { id: "storm-product", days: 30, stage: "prod" },
      new Date("2026-12-11T00:00:00.000Z"),
    );
    const ids = dashboard.tiles.map((tile) => tile.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "discord_members",
        "discord_messages",
        "discord_joins_leaves",
        "discord_top_channels",
      ]),
    );
    const members = dashboard.tiles.find(
      (tile) => tile.id === "discord_members",
    );
    expect(members?.kind === "stat" && members.items).toEqual([
      { label: "Members", value: 640 },
      { label: "Active Members (7d)", value: 2 },
      { label: "Active Members (30d)", value: 2 },
    ]);

    // A later sync of the same range with a day removed clears it, and rows
    // outside the range or for another guild are untouched.
    await post(
      "discord-archive-daily-stats",
      dailyBody({
        guildKey: "other",
        rangeStartDay: "2026-12-09",
        rangeEndDay: "2026-12-09",
        guildDays: [guildDay("2026-12-09", { messages: 999 })],
        channelDays: [],
        authorDays: [],
      }),
    );
    await post(
      "discord-archive-daily-stats",
      dailyBody({
        rangeStartDay: "2026-12-09",
        rangeEndDay: "2026-12-09",
        guildDays: [],
        channelDays: [],
        authorDays: [],
      }),
    );
    const cleared = await repo.getDiscordArchiveStats("tsmc");
    expect(cleared.daily.at(-2)?.messages).toBe(0);
    expect(cleared.daily.at(-1)?.messages).toBe(12);
    expect(cleared.activeMembers7d).toBe(1);
    const otherGuild = await repo.getDiscordArchiveStats("other");
    expect(otherGuild.daily.at(-1)?.messages).toBe(999);
  });

  it("renders empty Discord tiles before the first archive sync", async () => {
    const { repo } = setup();
    const dashboard = await repo.getDashboard(
      { id: "storm-product", days: 30, stage: "prod" },
      new Date("2026-12-11T00:00:00.000Z"),
    );
    const members = dashboard.tiles.find(
      (tile) => tile.id === "discord_members",
    );
    expect(members?.kind === "stat" && members.items).toEqual([
      { label: "Active Members (7d)", value: 0 },
      { label: "Active Members (30d)", value: 0 },
    ]);
    const channels = dashboard.tiles.find(
      (tile) => tile.id === "discord_top_channels",
    );
    expect(channels?.kind === "table" && channels.rows).toEqual([]);
  });
});

describe("discord archive members route", () => {
  it("requires auth and validates the body", async () => {
    const { post } = setup();
    const noToken = await post(
      "discord-archive-members",
      membersBody({}),
      null,
    );
    expect(noToken.status).toBe(401);
    const invalid = await post(
      "discord-archive-members",
      membersBody({ members: [member(alice), member(alice)] }),
    );
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: "validation_failed" });
  });

  it("upserts members and marks absent ones as left only on the final chunk", async () => {
    const { post } = setup();
    const first = await post("discord-archive-members", membersBody({}));
    expect(await first.json()).toEqual({ upserted: 2, markedLeft: 0 });

    const chunk = await post(
      "discord-archive-members",
      membersBody({
        snapshotId: SNAPSHOT_B,
        members: [member(alice)],
        final: false,
      }),
    );
    expect(await chunk.json()).toEqual({ upserted: 1, markedLeft: 0 });

    const final = await post(
      "discord-archive-members",
      membersBody({
        snapshotId: SNAPSHOT_B,
        capturedAt: "2026-12-17T04:00:00.000Z",
        members: [],
        final: true,
      }),
    );
    expect(await final.json()).toEqual({ upserted: 0, markedLeft: 1 });

    // Replaying the final chunk does not re-mark members already marked left.
    const replay = await post(
      "discord-archive-members",
      membersBody({ snapshotId: SNAPSHOT_B, members: [], final: true }),
    );
    expect(await replay.json()).toEqual({ upserted: 0, markedLeft: 0 });
  });
});
