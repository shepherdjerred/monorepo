import { afterAll, beforeEach, describe, expect, test } from "vitest";
import {
  ConfirmationIntentPayloadSchema,
  createPermissionSet,
  rootPermissions,
} from "@scout-for-lol/data";
import type { CreationAccess } from "#src/explore/creation/capability.ts";
import type { CreationToolContext } from "#src/explore/creation/context.ts";
import {
  NON_ARAM_QUEUES,
  prepareSubscriptionUpdate,
} from "#src/explore/creation/prepare-subscription-update.ts";
import { DiscordUpstreamError } from "#src/lib/discord-rest.ts";
import {
  createPlayerAdminFixtures,
  createTestDatabase,
} from "#src/testing/test-database.ts";
import {
  testAccountId,
  testChannelId,
  testGuildId,
} from "#src/testing/test-ids.ts";

const { prisma } = createTestDatabase("prepare-subscription-update");
const GUILD = testGuildId("530001");
const OLD = testChannelId("530002");
const NEW = testChannelId("530003");
const REQUESTER = testAccountId("530004");
const { createPlayer, createSubscription } = createPlayerAdminFixtures(
  prisma,
  GUILD,
  REQUESTER,
);

const allowed: CreationAccess = {
  kind: "resolved",
  guilds: [
    { guildId: GUILD, name: "Test Server", permissions: rootPermissions() },
  ],
};

function context(
  overrides: Partial<CreationToolContext> = {},
): CreationToolContext {
  return {
    capability: { guildIds: [GUILD], surface: "web" },
    requesterId: REQUESTER,
    track: async (_toolName, work) => await work(),
    db: prisma,
    access: () => Promise.resolve(allowed),
    listChannels: () =>
      Promise.resolve([
        { id: OLD, name: "old-feed", parentId: null },
        { id: NEW, name: "new-feed", parentId: null },
      ]),
    findMembers: () => Promise.resolve([]),
    isMember: () => Promise.resolve(false),
    resolvePuuid: () => {
      throw new Error("A feed update never resolves a Riot account");
    },
    now: () => new Date("2026-09-05T00:00:00.000Z"),
    newIdempotencyKey: () => crypto.randomUUID(),
    ...overrides,
  };
}

async function prepare(
  input: Record<string, unknown>,
  overrides?: Partial<CreationToolContext>,
) {
  return await prepareSubscriptionUpdate(context(overrides), {
    guildId: GUILD,
    ...input,
  });
}

async function mintedPayload() {
  const row = await prisma.confirmationIntent.findFirstOrThrow();
  return ConfirmationIntentPayloadSchema.parse(JSON.parse(row.payload));
}

beforeEach(async () => {
  await prisma.confirmationIntent.deleteMany();
  await prisma.subscription.deleteMany();
  await prisma.player.deleteMany();
  const alpha = await createPlayer("Alpha");
  await createSubscription(alpha.id, OLD);
  const bravo = await createPlayer("Bravo");
  await createSubscription(bravo.id, OLD);
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("prepareSubscriptionUpdate proposals", () => {
  test("describes a move of every feed in a channel", async () => {
    const result = await prepare({ fromChannelId: OLD, toChannelId: NEW });

    expect(result.intent?.summary).toBe(
      "Update 2 feeds in Test Server: move from #old-feed to #new-feed.",
    );
    const payload = await mintedPayload();
    expect(payload).toEqual({
      kind: "subscription_update",
      guildId: GUILD,
      aliases: "all",
      fromChannelId: OLD,
      toChannelId: NEW,
    });
  });

  test("names the players and de-duplicates a queue list", async () => {
    const result = await prepare({
      aliases: ["Alpha", "Bravo"],
      queues: ["solo", "solo", "flex"],
    });

    expect(result.intent?.summary).toContain(
      "Update Alpha, Bravo in Test Server: filter queues to",
    );
    const payload = await mintedPayload();
    if (payload.kind !== "subscription_update") {
      throw new Error("Expected a subscription update");
    }
    expect(payload.filters?.filters).toEqual([
      { type: "queue", queues: ["solo", "flex"] },
    ]);
  });

  test.each([{ queues: null }, { excludeAram: false }])(
    "clears queue filters for %j",
    async (change) => {
      const result = await prepare({ aliases: ["Alpha"], ...change });

      expect(result.intent?.summary).toBe(
        "Update Alpha in Test Server: clear queue filters (notify all queues).",
      );
      await expect(mintedPayload()).resolves.toMatchObject({ filters: null });
    },
  );

  test("excludes every ARAM queue and nothing else", () => {
    expect(NON_ARAM_QUEUES.filter((queue) => queue.includes("aram"))).toEqual(
      [],
    );
    expect(NON_ARAM_QUEUES).toEqual(expect.arrayContaining(["solo", "flex"]));
  });
});

describe("prepareSubscriptionUpdate refusals", () => {
  test.each([
    [{ aliases: ["Alpha"] }, "changes nothing"],
    [{ fromChannelId: OLD, toChannelId: OLD }, "are the same"],
    [{ excludeAram: true }, "Specify which player aliases"],
    [
      { aliases: ["Alpha"], excludeAram: true, queues: ["solo"] },
      "either excludeAram or queues",
    ],
    [{ aliases: ["Alpha"], toChannelId: OLD }, "already posting"],
    [{ fromChannelId: NEW, excludeAram: true }, "No matching player feeds"],
    [{ aliases: ["Alpha", "Ghost"], excludeAram: true }, 'named "Ghost"'],
  ])("refuses %j without minting", async (input, message) => {
    const result = await prepare(input);

    expect(result).toMatchObject({ kind: "invalid", intent: null });
    expect(result.message).toContain(message);
    await expect(prisma.confirmationIntent.count()).resolves.toBe(0);
  });

  test("refuses a member without permission to update feeds", async () => {
    const result = await prepare(
      { aliases: ["Alpha"], excludeAram: true },
      {
        access: () =>
          Promise.resolve({
            kind: "resolved",
            guilds: [
              {
                guildId: GUILD,
                name: "Test Server",
                permissions: createPermissionSet([]),
              },
            ],
          }),
      },
    );

    expect(result.kind).toBe("forbidden_target");
  });

  test("reports a Discord outage as unverifiable, not as a bad channel", async () => {
    const result = await prepare(
      { aliases: ["Alpha"], toChannelId: NEW },
      {
        listChannels: () =>
          Promise.reject(
            new DiscordUpstreamError("fetch_error", "unreachable"),
          ),
      },
    );

    expect(result.kind).toBe("verification_unavailable");
  });
});
