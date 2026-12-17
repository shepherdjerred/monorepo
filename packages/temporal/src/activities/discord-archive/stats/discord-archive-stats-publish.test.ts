import {
  DiscordArchiveDailyStatsSyncPayloadSchema,
  DiscordArchiveMembersSyncPayloadSchema,
} from "@shepherdjerred/analytics/shared/ingest-contract.ts";
import { describe, expect, test } from "vitest";
import {
  ledgerObjectKey,
  MemberLedgerSchema,
} from "#shared/discord-archive/analytics/member-ledger.ts";
import { memoryStore } from "#activities/discord-archive/testing/memory-store.ts";
import {
  publishDiscordArchiveStatsWithDeps,
  type PublishStatsDeps,
} from "./discord-archive-stats-publish.ts";
import {
  seedSnapshot,
  TSMC,
  type TestMember,
  type TestSnapshot,
} from "./discord-archive-stats-fixtures.ts";

const SNAP_1 = "00000000-0000-4000-8000-000000000001";
const SNAP_2 = "00000000-0000-4000-8000-000000000002";
const GENERAL = "300000000000000001";
const THREAD = "300000000000000002";
const GONE = "300000000000000003";
const ALICE = "200000000000000001";
const BOB = "200000000000000002";
const CAROL = "200000000000000003";
const ENV = {
  ANALYTICS_URL: "http://analytics.test:7460/",
  ANALYTICS_INTERNAL_TOKEN: "secret-token",
};

const STATS_PATH = "/api/v1/internal/discord-archive-daily-stats";
const MEMBERS_PATH = "/api/v1/internal/discord-archive-members";

type Post = { path: string; body: unknown };

function statsPosts(posts: readonly Post[]) {
  return posts
    .filter((post) => post.path === STATS_PATH)
    .map((post) => DiscordArchiveDailyStatsSyncPayloadSchema.parse(post.body));
}

function memberPosts(posts: readonly Post[]) {
  return posts
    .filter((post) => post.path === MEMBERS_PATH)
    .map((post) => DiscordArchiveMembersSyncPayloadSchema.parse(post.body));
}

function harness() {
  const { store, objects, puts } = memoryStore();
  const posts: Post[] = [];
  const heartbeats: unknown[] = [];
  const deps: PublishStatsDeps = {
    store,
    env: ENV,
    heartbeat: (details) => {
      heartbeats.push(details);
    },
    now: () => new Date("2026-12-16T00:00:00Z"),
    fetchImpl: (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const path = new URL(url).pathname;
      const body: unknown =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      posts.push({ path, body });
      expect(new Headers(init?.headers).get("Authorization")).toBe(
        "Bearer secret-token",
      );
      return Promise.resolve(
        Response.json(
          path === MEMBERS_PATH
            ? { upserted: 0, markedLeft: 0 }
            : { days: 1, guildRows: 1, channelRows: 0, authorRows: 0 },
        ),
      );
    },
  };
  return { store, objects, puts, posts, heartbeats, deps };
}

const member = (id: string, joinedAt: string): TestMember => ({
  id,
  username: `user-${id.slice(-1)}`,
  joinedAt,
});

const FIRST: TestSnapshot = {
  snapshotId: SNAP_1,
  createdAt: "2026-12-03T12:00:00.000Z",
  approximateMemberCount: 3,
  channels: [
    {
      id: GENERAL,
      name: "general",
      messages: [
        {
          id: "400000000000000001",
          authorId: ALICE,
          timestamp: "2026-12-01T10:00:00.000Z",
        },
        {
          id: "400000000000000002",
          authorId: BOB,
          timestamp: "2026-12-01T23:59:59.000Z",
        },
        {
          id: "400000000000000003",
          authorId: CAROL,
          timestamp: "2026-12-02T01:00:00.000Z",
          deletedAt: "2026-12-03T12:00:00.000Z",
        },
        {
          id: "400000000000000004",
          authorId: ALICE,
          timestamp: "2026-12-03T01:00:00.000Z",
        },
      ],
    },
    {
      id: THREAD,
      name: "build-plans",
      parentId: GENERAL,
      visibility: "inventory-only",
      messages: [
        {
          id: "400000000000000005",
          authorId: BOB,
          timestamp: "2026-12-03T02:00:00.000Z",
        },
      ],
    },
    {
      id: GONE,
      name: "removed",
      visibility: "unlisted",
      messages: [
        {
          id: "400000000000000006",
          authorId: ALICE,
          timestamp: "2026-12-03T03:00:00.000Z",
        },
      ],
    },
  ],
  members: [
    member(ALICE, "2026-11-30T00:00:00.000000+00:00"),
    member(BOB, "2026-12-01T09:00:00.000000+00:00"),
    member(CAROL, "2026-12-02T00:30:00.000000+00:00"),
  ],
};

const SECOND: TestSnapshot = {
  snapshotId: SNAP_2,
  createdAt: "2026-12-04T12:00:00.000Z",
  approximateMemberCount: 2,
  channels: [{ id: GENERAL, name: "general", messages: [] }],
  members: [
    member(ALICE, "2026-11-30T00:00:00.000000+00:00"),
    member(BOB, "2026-12-01T09:00:00.000000+00:00"),
  ],
};

describe("publishDiscordArchiveStats", () => {
  test("posts full-history stats and the member list for a verified snapshot", async () => {
    const { store, deps, posts, heartbeats } = harness();
    await seedSnapshot(store, FIRST);

    const result = await publishDiscordArchiveStatsWithDeps(
      { guild: "tsmc", snapshotId: SNAP_1 },
      deps,
    );

    expect(result).toMatchObject({
      guild: "tsmc",
      snapshotId: SNAP_1,
      startDay: "2026-11-30",
      endDay: "2026-12-03",
      statsChunks: 1,
      memberChunks: 1,
      members: 3,
      unnamedChannelIds: [GONE],
    });
    expect(posts.map((post) => post.path)).toEqual([STATS_PATH, MEMBERS_PATH]);
    const [stats] = statsPosts(posts);
    expect(stats).toMatchObject({
      guildKey: "tsmc",
      guildId: TSMC.guildId,
      rangeStartDay: "2026-11-30",
      rangeEndDay: "2026-12-03",
    });
    expect(stats?.guildDays).toEqual([
      {
        day: "2026-11-30",
        messages: 0,
        activeAuthors: 0,
        newAuthors: 0,
        joins: 1,
        leaves: 0,
        memberCount: null,
        deletedMessages: 0,
      },
      {
        day: "2026-12-01",
        messages: 2,
        activeAuthors: 2,
        newAuthors: 2,
        joins: 1,
        leaves: 0,
        memberCount: null,
        deletedMessages: 0,
      },
      // Carol's only message is deleted: not counted, not new.
      {
        day: "2026-12-02",
        messages: 0,
        activeAuthors: 0,
        newAuthors: 0,
        joins: 1,
        leaves: 0,
        memberCount: null,
        deletedMessages: 0,
      },
      {
        day: "2026-12-03",
        messages: 3,
        activeAuthors: 2,
        newAuthors: 0,
        joins: 0,
        leaves: 0,
        memberCount: 3,
        deletedMessages: 1,
      },
    ]);
    expect(
      stats?.channelDays.filter((row) => row.day === "2026-12-03"),
    ).toEqual([
      {
        day: "2026-12-03",
        channelId: GENERAL,
        channelName: "general",
        parentId: null,
        messages: 1,
        activeAuthors: 1,
      },
      {
        day: "2026-12-03",
        channelId: THREAD,
        channelName: "build-plans",
        parentId: GENERAL,
        messages: 1,
        activeAuthors: 1,
      },
      // A channel in no inventory is labelled by its ID.
      {
        day: "2026-12-03",
        channelId: GONE,
        channelName: GONE,
        parentId: null,
        messages: 1,
        activeAuthors: 1,
      },
    ]);
    const [members] = memberPosts(posts);
    expect(members).toMatchObject({
      guildKey: "tsmc",
      snapshotId: SNAP_1,
      capturedAt: FIRST.createdAt,
      final: true,
    });
    expect(
      members?.members.map((entry) => [entry.userId, entry.joinedAt]),
    ).toEqual([
      [ALICE, "2026-11-30T00:00:00.000Z"],
      [BOB, "2026-12-01T09:00:00.000Z"],
      [CAROL, "2026-12-02T00:30:00.000Z"],
    ]);
    expect(heartbeats.length).toBeGreaterThan(0);
  });

  test("a later snapshot records the leave and drops the member from the list", async () => {
    const { store, objects, deps, posts } = harness();
    await seedSnapshot(store, FIRST);
    await seedSnapshot(store, SECOND);
    await publishDiscordArchiveStatsWithDeps(
      { guild: "tsmc", snapshotId: SNAP_1 },
      deps,
    );
    posts.length = 0;

    await publishDiscordArchiveStatsWithDeps(
      { guild: "tsmc", snapshotId: SNAP_2 },
      deps,
    );

    const [stats] = statsPosts(posts);
    expect(stats?.guildDays.filter((row) => row.leaves > 0)).toEqual([
      expect.objectContaining({
        day: "2026-12-04",
        leaves: 1,
        memberCount: 2,
      }),
    ]);
    const [members] = memberPosts(posts);
    expect(members?.members.map((entry) => entry.userId)).toEqual([ALICE, BOB]);
    const ledgerBytes = objects.get(ledgerObjectKey(TSMC.guildId));
    const ledger = MemberLedgerSchema.parse(
      JSON.parse(new TextDecoder().decode(ledgerBytes)),
    );
    expect(ledger.lastSnapshotId).toBe(SNAP_2);
    expect(ledger.members[CAROL]?.intervals).toEqual([
      {
        joinedAt: "2026-12-02T00:30:00.000Z",
        leftAt: "2026-12-04T12:00:00.000Z",
      },
    ]);
  });

  test("re-running the same snapshot is idempotent: the ledger is not rewritten and the payloads repeat", async () => {
    const { store, puts, deps, posts } = harness();
    await seedSnapshot(store, FIRST);
    await publishDiscordArchiveStatsWithDeps(
      { guild: "tsmc", snapshotId: SNAP_1 },
      deps,
    );
    const ledgerWrites = puts.filter(
      (key) => key === ledgerObjectKey(TSMC.guildId),
    );
    const first = structuredClone(posts);
    posts.length = 0;

    await publishDiscordArchiveStatsWithDeps(
      { guild: "tsmc", snapshotId: SNAP_1 },
      deps,
    );

    expect(posts).toEqual(first);
    expect(
      puts.filter((key) => key === ledgerObjectKey(TSMC.guildId)),
    ).toHaveLength(ledgerWrites.length);
  });
});

describe("publishDiscordArchiveStats guards", () => {
  test("refuses to publish an older snapshot after a newer one without posting", async () => {
    const { store, deps, posts } = harness();
    await seedSnapshot(store, FIRST);
    await seedSnapshot(store, SECOND);
    await publishDiscordArchiveStatsWithDeps(
      { guild: "tsmc", snapshotId: SNAP_2 },
      deps,
    );
    posts.length = 0;

    await expect(
      publishDiscordArchiveStatsWithDeps(
        { guild: "tsmc", snapshotId: SNAP_1 },
        deps,
      ),
    ).rejects.toThrow(/refusing to apply snapshot/u);
    expect(posts).toEqual([]);
  });

  test("sends members in chunks of 1000 and sets final only on the last", async () => {
    const { store, deps, posts } = harness();
    const members = Array.from({ length: 2001 }, (_unused, index) =>
      member(
        String(200_000_000_000_001_000n + BigInt(index)),
        "2026-11-01T00:00:00.000Z",
      ),
    );
    await seedSnapshot(store, { ...FIRST, channels: [], members });

    await publishDiscordArchiveStatsWithDeps(
      { guild: "tsmc", snapshotId: SNAP_1 },
      deps,
    );

    const chunks = memberPosts(posts);
    expect(chunks.map((chunk) => chunk.members.length)).toEqual([
      1000, 1000, 1,
    ]);
    expect(chunks.map((chunk) => chunk.final)).toEqual([false, false, true]);
  });

  test("fails loudly on missing configuration, a non-publishing guild and a failed POST", async () => {
    const { store, deps } = harness();
    await seedSnapshot(store, FIRST);
    await expect(
      publishDiscordArchiveStatsWithDeps(
        { guild: "tsmc", snapshotId: SNAP_1 },
        { ...deps, env: {} },
      ),
    ).rejects.toThrow(/ANALYTICS_URL, ANALYTICS_INTERNAL_TOKEN/u);
    await expect(
      publishDiscordArchiveStatsWithDeps(
        { guild: "glitter-boys", snapshotId: SNAP_1 },
        deps,
      ),
    ).rejects.toThrow(/does not publish analytics/u);
    await expect(
      publishDiscordArchiveStatsWithDeps(
        { guild: "tsmc", snapshotId: SNAP_1 },
        {
          ...deps,
          fetchImpl: async () =>
            new Response("boom secret-token", { status: 502 }),
        },
      ),
    ).rejects.toThrow(/HTTP 502: boom <redacted>/u);
  });

  test("rejects a snapshot that does not exist", async () => {
    const { deps } = harness();
    await expect(
      publishDiscordArchiveStatsWithDeps(
        { guild: "tsmc", snapshotId: SNAP_1 },
        deps,
      ),
    ).rejects.toThrow(/missing required object/u);
  });
});
