import { afterAll, beforeEach, describe, expect, test } from "vitest";
import {
  DiscordAccountIdSchema,
  DiscordChannelIdSchema,
  DiscordGuildIdSchema,
  serializeSubscriptionFilters,
} from "@scout-for-lol/data";
import {
  createOfflineTrpcHarness,
  resetSubscriptionTables,
  seedPlayerSubscription,
} from "#src/testing/test-trpc-caller.ts";

// Offline tRPC harness: real router + audit writes, no Discord OAuth, no real
// Discord backing. See src/testing/test-trpc-caller.ts.
const trpc = await createOfflineTrpcHarness("trpc-filters-test");
const { prisma: testPrisma } = trpc;

const guildId = DiscordGuildIdSchema.parse("100000000000000001");
const otherGuildId = DiscordGuildIdSchema.parse("100000000000000002");
const channelId = DiscordChannelIdSchema.parse("200000000000000001");
const secondChannelId = DiscordChannelIdSchema.parse("200000000000000002");
const actorDiscordId = DiscordAccountIdSchema.parse("300000000000000001");

async function seedSubscription(
  alias: string,
  targetChannelId = channelId,
  targetGuildId = guildId,
) {
  return seedPlayerSubscription(testPrisma, {
    alias,
    guildId: targetGuildId,
    channelId: targetChannelId,
    actorDiscordId,
  });
}

beforeEach(async () => {
  await resetSubscriptionTables(testPrisma);
  await testPrisma.guildPermissionError.deleteMany();
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

describe("subscription.setFilters (tRPC web mutation, no login)", () => {
  test("updates the row and writes an audit entry", async () => {
    await seedSubscription("Solo");

    const result = await trpc.authedCaller().subscription.setFilters({
      guildId,
      channelId,
      alias: "Solo",
      filters: { version: 1, filters: [{ type: "queue", queues: ["solo"] }] },
    });
    expect(result.kind).toBe("updated");

    const row = await testPrisma.subscription.findFirst({
      where: { serverId: guildId, channelId },
    });
    expect(row?.filters).toBe(
      serializeSubscriptionFilters({
        version: 1,
        filters: [{ type: "queue", queues: ["solo"] }],
      }).toString(),
    );

    const audit = await testPrisma.auditLog.findFirst({
      where: { serverId: guildId, action: "SUBSCRIPTION_SET_FILTERS" },
    });
    expect(audit).not.toBeNull();
  });

  test("rejects an unauthenticated caller", async () => {
    await expect(
      trpc.anonCaller().subscription.setFilters({
        guildId,
        channelId,
        alias: "Solo",
        filters: null,
      }),
    ).rejects.toThrow();
  });
});

describe("subscription.setChannelFilters (bulk, no login)", () => {
  test("updates every subscription in the channel + audits", async () => {
    await seedSubscription("A");
    await seedSubscription("B");

    const result = await trpc.authedCaller().subscription.setChannelFilters({
      guildId,
      channelId,
      filters: { version: 1, filters: [{ type: "queue", queues: ["flex"] }] },
    });
    expect(result).toEqual({ kind: "updated", count: 2 });

    const rows = await testPrisma.subscription.findMany({
      where: { serverId: guildId, channelId },
    });
    expect(rows.every((r) => r.filters !== null)).toBe(true);

    const audit = await testPrisma.auditLog.findFirst({
      where: { serverId: guildId, action: "SUBSCRIPTION_BULK_SET_FILTERS" },
    });
    expect(audit).not.toBeNull();
  });

  test("updates every subscription across all channels when channelId is omitted", async () => {
    await seedSubscription("A", channelId);
    await seedSubscription("B", secondChannelId);

    const result = await trpc.authedCaller().subscription.setChannelFilters({
      guildId,
      filters: {
        version: 1,
        filters: [{ type: "queue", queues: ["solo", "flex"] }],
      },
    });
    expect(result).toEqual({ kind: "updated", count: 2 });

    const rows = await testPrisma.subscription.findMany({
      where: { serverId: guildId },
    });
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.filters !== null)).toBe(true);
  });
});

describe("subscription.permissionErrors (read-only guild query)", () => {
  test("returns active permission errors for the guild and excludes resolved or foreign rows", async () => {
    const now = new Date();
    await testPrisma.guildPermissionError.createMany({
      data: [
        {
          serverId: guildId,
          channelId,
          errorType: "missing_permissions",
          errorReason: "Missing Send Messages",
          firstOccurrence: now,
          lastOccurrence: now,
          consecutiveErrorCount: 4,
        },
        {
          serverId: guildId,
          channelId: secondChannelId,
          errorType: "none",
          errorReason: null,
          firstOccurrence: now,
          lastOccurrence: now,
          consecutiveErrorCount: 0,
        },
        {
          serverId: otherGuildId,
          channelId,
          errorType: "missing_permissions",
          errorReason: "Other guild",
          firstOccurrence: now,
          lastOccurrence: now,
          consecutiveErrorCount: 7,
        },
      ],
    });

    const errors = await trpc
      .authedCaller()
      .subscription.permissionErrors({ guildId });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      channelId,
      errorType: "missing_permissions",
      consecutiveErrorCount: 4,
    });
  });

  test("rejects an unauthenticated caller", async () => {
    await expect(
      trpc.anonCaller().subscription.permissionErrors({ guildId }),
    ).rejects.toThrow();
  });
});

describe("subscription.bulkMoveChannel (bulk move + deduplication + audit)", () => {
  test("moves subscriptions from a broken channel, deduplicates existing target subs, and audits", async () => {
    const playerA = await seedSubscription("A", channelId);
    await seedSubscription("B", channelId);
    // Player A is already subscribed in secondChannelId — bulk move must
    // deduplicate rather than throwing a unique-constraint error.
    await testPrisma.subscription.create({
      data: {
        playerId: playerA.id,
        channelId: secondChannelId,
        serverId: guildId,
        creatorDiscordId: actorDiscordId,
        createdTime: new Date(),
        updatedTime: new Date(),
      },
    });

    const result = await trpc.authedCaller().subscription.bulkMoveChannel({
      guildId,
      fromChannelId: channelId,
      toChannelId: secondChannelId,
    });
    expect(result).toEqual({
      kind: "moved",
      movedCount: 1,
      deduplicatedCount: 1,
    });

    const remainingInSource = await testPrisma.subscription.findMany({
      where: { serverId: guildId, channelId },
    });
    expect(remainingInSource).toHaveLength(0);

    const rowsInTarget = await testPrisma.subscription.findMany({
      where: { serverId: guildId, channelId: secondChannelId },
    });
    expect(rowsInTarget).toHaveLength(2);

    const audit = await testPrisma.auditLog.findFirst({
      where: { serverId: guildId, action: "SUBSCRIPTION_MOVE" },
    });
    expect(audit).not.toBeNull();
    expect(audit?.targetChannelId).toBe(secondChannelId);
  });

  test("rejects moving to the same channel", async () => {
    await expect(
      trpc.authedCaller().subscription.bulkMoveChannel({
        guildId,
        fromChannelId: channelId,
        toChannelId: channelId,
      }),
    ).rejects.toThrow("Source and destination channels are the same");
  });

  test("rejects an unauthenticated caller", async () => {
    await expect(
      trpc.anonCaller().subscription.bulkMoveChannel({
        guildId,
        toChannelId: secondChannelId,
      }),
    ).rejects.toThrow();
  });
});

describe("subscription.excludeQueues (preserves existing restrictions)", () => {
  test("excludes ARAM from unfiltered and mixed subs without broadening solo-only or breaking ARAM-only subs", async () => {
    await seedSubscription("Unfiltered", channelId);
    await seedSubscription("SoloOnly", channelId);
    await seedSubscription("MixedWithAram", secondChannelId);
    await seedSubscription("AramOnly", secondChannelId);

    const caller = trpc.authedCaller();
    await caller.subscription.setFilters({
      guildId,
      channelId,
      alias: "SoloOnly",
      filters: { version: 1, filters: [{ type: "queue", queues: ["solo"] }] },
    });
    await caller.subscription.setFilters({
      guildId,
      channelId: secondChannelId,
      alias: "MixedWithAram",
      filters: {
        version: 1,
        filters: [{ type: "queue", queues: ["solo", "aram", "aram mayhem"] }],
      },
    });
    await caller.subscription.setFilters({
      guildId,
      channelId: secondChannelId,
      alias: "AramOnly",
      filters: {
        version: 1,
        filters: [{ type: "queue", queues: ["aram", "aram clash"] }],
      },
    });

    const result = await caller.subscription.excludeQueues({
      guildId,
      excludedQueues: [
        "aram",
        "aram clash",
        "aram mayhem",
        "classic aram mayhem",
      ],
    });
    expect(result).toEqual({
      kind: "updated",
      updatedCount: 2,
      unchangedCount: 1,
      skippedCount: 1,
    });

    const rows = await testPrisma.subscription.findMany({
      where: { serverId: guildId },
      include: { player: { select: { alias: true } } },
    });
    const byAlias = new Map(rows.map((r) => [r.player.alias, r.filters]));

    // SoloOnly stayed strictly ["solo"] — never broadened!
    expect(byAlias.get("SoloOnly")).toBe(
      serializeSubscriptionFilters({
        version: 1,
        filters: [{ type: "queue", queues: ["solo"] }],
      }).toString(),
    );
    // MixedWithAram narrowed to ["solo"] only
    expect(byAlias.get("MixedWithAram")).toBe(
      serializeSubscriptionFilters({
        version: 1,
        filters: [{ type: "queue", queues: ["solo"] }],
      }).toString(),
    );
    // AramOnly stayed untouched rather than creating an invalid empty allow-list
    expect(byAlias.get("AramOnly")).toBe(
      serializeSubscriptionFilters({
        version: 1,
        filters: [{ type: "queue", queues: ["aram", "aram clash"] }],
      }).toString(),
    );
    // Unfiltered now excludes ARAM queues while allowing non-ARAM queues
    const unfiltered = byAlias.get("Unfiltered") ?? "";
    expect(unfiltered).toContain('"solo"');
    expect(unfiltered).not.toContain('"aram"');
    expect(unfiltered).not.toContain('"aram mayhem"');
  });
});
