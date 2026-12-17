import type { OwnedTestDatabaseHandle } from "@shepherdjerred/test-postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMigratedTestDatabase } from "./postgres-test-database.ts";
import type { AnalyticsRepository } from "#infrastructure/repository.ts";
import type {
  DiscordArchiveDailyStatsSyncPayload,
  DiscordArchiveMembersSyncPayload,
} from "#shared/ingest-contract.ts";

const SNAPSHOT_A = "6f1c2f6e-8d3a-4a9a-9c71-3f0f4d1c2b10";
const SNAPSHOT_B = "0b3a8f7e-5a47-4a35-8f4e-6d2b1d4f9c11";
const SNAPSHOT_C = "9d2f6b3a-1c4e-4b7a-8e5d-2a6c0f1b3d44";
const GENERAL = "100000000000000001";
const ALICE = "200000000000000001";
const BOB = "200000000000000002";
const CAROL = "200000000000000003";

let dbHandle: OwnedTestDatabaseHandle | undefined;
let repo: AnalyticsRepository | undefined;

beforeAll(async () => {
  const migrated = await createMigratedTestDatabase();
  dbHandle = migrated.dbHandle;
  repo = migrated.repo;
});

afterAll(async () => {
  if (repo !== undefined) await repo.close();
  if (dbHandle !== undefined) await dbHandle.drop();
});

function requireRepo(): AnalyticsRepository {
  if (repo === undefined) throw new Error("Repository not initialized");
  return repo;
}

function guildDay(day: string, overrides: Partial<{ messages: number }> = {}) {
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

function dailyPayload(
  guildKey: string,
  overrides: Partial<DiscordArchiveDailyStatsSyncPayload> = {},
): DiscordArchiveDailyStatsSyncPayload {
  return {
    guildKey,
    guildId: "1043751242649829436",
    snapshotId: SNAPSHOT_A,
    rangeStartDay: "2026-12-01",
    rangeEndDay: "2026-12-10",
    guildDays: [
      {
        ...guildDay("2026-12-09", { messages: 30 }),
        activeAuthors: 2,
        joins: 3,
      },
      {
        ...guildDay("2026-12-10", { messages: 12 }),
        activeAuthors: 1,
        memberCount: 640,
      },
    ],
    channelDays: [
      {
        day: "2026-12-09",
        channelId: GENERAL,
        channelName: "general",
        parentId: null,
        messages: 30,
        activeAuthors: 2,
      },
    ],
    authorDays: [
      { day: "2026-12-09", authorId: ALICE, messages: 20 },
      { day: "2026-12-09", authorId: BOB, messages: 10 },
      { day: "2026-12-10", authorId: ALICE, messages: 12 },
    ],
    ...overrides,
  };
}

function memberRow(
  userId: string,
  joinedAt: string | null = "2026-01-02T03:04:05.000Z",
) {
  return {
    userId,
    username: `user${userId.slice(-2)}`,
    globalName: null,
    bot: false,
    joinedAt,
    roleIds: ["400000000000000001", "400000000000000002"],
  };
}

function membersPayload(
  overrides: Partial<DiscordArchiveMembersSyncPayload> = {},
): DiscordArchiveMembersSyncPayload {
  return {
    guildKey: "members-guild",
    guildId: "1043751242649829436",
    snapshotId: SNAPSHOT_A,
    capturedAt: "2026-12-16T04:00:00.000Z",
    members: [memberRow(ALICE), memberRow(BOB), memberRow(CAROL)],
    final: true,
    ...overrides,
  };
}

async function memberStates(r: AnalyticsRepository) {
  const out = await r.executeReadOnlySql({
    query: `SELECT user_id, left_at IS NOT NULL AS left_guild, joined_at IS NOT NULL AS has_joined,
                   cardinality(role_ids) AS roles, last_seen_snapshot_id::text AS snapshot
            FROM discord_member WHERE guild_key = 'members-guild' ORDER BY user_id`,
    limit: 10,
  });
  return out.rows;
}

describe("analytics PostgreSQL 18 — Discord archive daily stats", () => {
  it("lets analytics_ro SELECT every archive table but not write them", async () => {
    const r = requireRepo();
    await r.replaceDiscordArchiveDailyStats(dailyPayload("grant-check"));
    await r.upsertDiscordArchiveMembers(
      membersPayload({ guildKey: "grant-check" }),
    );
    for (const table of [
      "discord_guild_daily",
      "discord_channel_daily",
      "discord_author_daily",
      "discord_member",
    ]) {
      const out = await r.executeReadOnlySql({
        query: `SELECT COUNT(*)::int AS n FROM ${table} WHERE guild_key = 'grant-check'`,
        limit: 1,
      });
      expect(out.rows[0]?.["n"]).toBeGreaterThan(0);
    }
    await expect(
      r.executeReadOnlySql({
        query: "DELETE FROM discord_guild_daily",
        limit: 1,
      }),
    ).rejects.toThrow();
  });

  it("replaces a day range idempotently, clears emptied days, and isolates guilds", async () => {
    const r = requireRepo();
    const expectedResult = {
      days: 10,
      guildRows: 2,
      channelRows: 1,
      authorRows: 3,
    };
    expect(
      await r.replaceDiscordArchiveDailyStats(dailyPayload("tsmc")),
    ).toEqual(expectedResult);
    expect(
      await r.replaceDiscordArchiveDailyStats(dailyPayload("tsmc")),
    ).toEqual(expectedResult);
    await r.replaceDiscordArchiveDailyStats(
      dailyPayload("other", {
        guildDays: [guildDay("2026-12-09", { messages: 999 })],
        channelDays: [],
        authorDays: [],
      }),
    );

    const counts = await r.executeReadOnlySql({
      query: `SELECT
          (SELECT COUNT(*)::int FROM discord_guild_daily WHERE guild_key = 'tsmc') AS guild,
          (SELECT COUNT(*)::int FROM discord_channel_daily WHERE guild_key = 'tsmc') AS channel,
          (SELECT COUNT(*)::int FROM discord_author_daily WHERE guild_key = 'tsmc') AS author`,
      limit: 1,
    });
    expect(counts.rows[0]).toEqual({ guild: 2, channel: 1, author: 3 });

    const stats = await r.getDiscordArchiveStats("tsmc");
    expect(stats.latestDay).toBe("2026-12-10");
    expect(stats.daily).toHaveLength(90);
    expect(stats.daily.at(-1)).toEqual({
      day: "2026-12-10",
      messages: 12,
      joins: 0,
      leaves: 0,
    });
    expect(stats.activeMembers7d).toBe(2);
    expect(stats.activeMembers30d).toBe(2);
    expect(stats.memberCount).toEqual({ day: "2026-12-10", count: 640 });
    expect(stats.topChannels).toEqual([
      {
        channelId: GENERAL,
        channelName: "general",
        messages: 30,
        authorDays: 2,
      },
    ]);

    const emptied = await r.replaceDiscordArchiveDailyStats(
      dailyPayload("tsmc", {
        rangeStartDay: "2026-12-09",
        rangeEndDay: "2026-12-10",
        guildDays: [],
        channelDays: [],
        authorDays: [],
      }),
    );
    expect(emptied).toEqual({
      days: 2,
      guildRows: 0,
      channelRows: 0,
      authorRows: 0,
    });
    const afterClear = await r.getDiscordArchiveStats("tsmc");
    expect(afterClear.latestDay).toBeNull();
    const otherGuild = await r.getDiscordArchiveStats("other");
    expect(otherGuild.latestDay).toBe("2026-12-09");
  });

  it("rolls the whole replace back when a later insert fails", async () => {
    const r = requireRepo();
    await r.replaceDiscordArchiveDailyStats(dailyPayload("atomic"));
    await expect(
      r.replaceDiscordArchiveDailyStats(
        dailyPayload("atomic", {
          guildDays: [guildDay("2026-12-09", { messages: 1 })],
          // An int4 overflow fails the channel insert after the delete and guild insert ran.
          channelDays: [
            {
              day: "2026-12-09",
              channelId: GENERAL,
              channelName: "x",
              parentId: null,
              messages: 3_000_000_000,
              activeAuthors: 1,
            },
          ],
        }),
      ),
    ).rejects.toThrow();
    const stats = await r.getDiscordArchiveStats("atomic");
    expect(stats.daily.at(-1)?.messages).toBe(12);
  });

  it("upserts members, clears left_at on return, and marks leavers only on the final chunk", async () => {
    const r = requireRepo();
    expect(await r.upsertDiscordArchiveMembers(membersPayload())).toEqual({
      upserted: 3,
      markedLeft: 0,
    });

    const chunkOne = await r.upsertDiscordArchiveMembers(
      membersPayload({
        snapshotId: SNAPSHOT_B,
        members: [memberRow(ALICE, null)],
        final: false,
      }),
    );
    expect(chunkOne).toEqual({ upserted: 1, markedLeft: 0 });

    const finalChunk = await r.upsertDiscordArchiveMembers(
      membersPayload({
        snapshotId: SNAPSHOT_B,
        capturedAt: "2026-12-17T04:00:00.000Z",
        members: [],
      }),
    );
    expect(finalChunk).toEqual({ upserted: 0, markedLeft: 2 });
    expect(await memberStates(r)).toEqual([
      {
        user_id: ALICE,
        left_guild: false,
        has_joined: true,
        roles: 2,
        snapshot: SNAPSHOT_B,
      },
      {
        user_id: BOB,
        left_guild: true,
        has_joined: true,
        roles: 2,
        snapshot: SNAPSHOT_A,
      },
      {
        user_id: CAROL,
        left_guild: true,
        has_joined: true,
        roles: 2,
        snapshot: SNAPSHOT_A,
      },
    ]);

    const replay = await r.upsertDiscordArchiveMembers(
      membersPayload({ snapshotId: SNAPSHOT_B, members: [] }),
    );
    expect(replay).toEqual({ upserted: 0, markedLeft: 0 });

    await r.upsertDiscordArchiveMembers(
      membersPayload({
        snapshotId: SNAPSHOT_C,
        members: [memberRow(ALICE), memberRow(BOB)],
        final: false,
      }),
    );
    const states = await memberStates(r);
    expect(states.map((row) => [row["user_id"], row["left_guild"]])).toEqual([
      [ALICE, false],
      [BOB, false],
      [CAROL, true],
    ]);
  });
});
