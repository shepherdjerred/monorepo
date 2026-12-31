import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import {
  ConfirmationIntentPayloadSchema,
  rootPermissions,
  type DiscordChannelId,
  type DiscordGuildId,
} from "@scout-for-lol/data";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import {
  addFlagOverride,
  resetFlagOverrides,
} from "#src/configuration/flags.ts";
import { CLASSIC_UNSCORABLE_MESSAGE } from "#src/lib/competitions/scorable.ts";
import * as databaseModule from "#src/database/index.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import {
  testAccountId,
  testChannelId,
  testGuildId,
} from "#src/testing/test-ids.ts";
import {
  createBotRestReader,
  installBotRestReader,
} from "#src/lib/discord/bot-rest.ts";
import { Routes } from "discord.js";

const GUILD = testGuildId("610001");
const ALLOWED_CHANNEL = testChannelId("610002");
const FOREIGN_CHANNEL = testChannelId("610003");
const ACTOR = testAccountId("910000601");
const BOT_ID = testAccountId("910000699");

const { prisma } = createTestDatabase("confirm-channel-override-test");
vi.doMock("#src/database/index.ts", () => ({
  ...databaseModule,
  prisma,
}));

const { confirmCreation } = await import("#src/explore/creation/confirm.ts");

function installGuildChannels(
  guildId: DiscordGuildId,
  channelIds: readonly DiscordChannelId[],
) {
  const reader = createBotRestReader({
    botUserId: BOT_ID,
    get: (route) => {
      if (route === Routes.guild(guildId)) {
        return Promise.resolve({
          id: guildId,
          name: "Override Test Guild",
          owner_id: ACTOR,
        });
      }
      if (route === Routes.guildChannels(guildId)) {
        return Promise.resolve(
          channelIds.map((id, idx) => ({
            id,
            name: `channel-${idx.toString()}`,
            type: 0,
            permission_overwrites: [],
          })),
        );
      }
      if (route === Routes.guildRoles(guildId)) {
        return Promise.resolve([
          { id: guildId, name: "@everyone", permissions: "3072" }, // VIEW_CHANNEL | SEND_MESSAGES
        ]);
      }
      if (route === Routes.guildMember(guildId, BOT_ID)) {
        return Promise.resolve({
          user: { id: BOT_ID, username: "scout-bot" },
          nick: null,
          avatar: null,
          roles: [],
        });
      }
      return Promise.reject(
        Object.assign(new Error("Unknown"), { code: 10_004 }),
      );
    },
  });
  return installBotRestReader(reader);
}

let restoreRest: (() => void) | null = null;

beforeAll(async () => {
  await initFeatureFlags({ environment: { FEATURE_FLAGS_MODE: "disabled" } });
});

beforeEach(async () => {
  await prisma.confirmationIntent.deleteMany();
  await prisma.report.deleteMany();
  await prisma.auditLog.deleteMany();
  resetFlagOverrides("explore_creation_enabled");
  addFlagOverride("explore_creation_enabled", true, { server: GUILD });
  // Off, as in production; outside it the client is on for everyone.
  resetFlagOverrides("scout_client_ingestion");
  addFlagOverride("scout_client_ingestion", false, { server: GUILD });
  restoreRest = installGuildChannels(GUILD, [ALLOWED_CHANNEL]);
});

afterEach(() => {
  restoreRest?.();
  restoreRest = null;
});

afterAll(async () => {
  resetFlagOverrides("explore_creation_enabled");
  resetFlagOverrides("scout_client_ingestion");
  await shutdownFeatureFlags();
  await prisma.$disconnect();
});

describe("confirmCreation channel override security", () => {
  test("rejects an unauthorized foreign channelId override before claiming the intent", async () => {
    const payload = ConfirmationIntentPayloadSchema.parse({
      kind: "report",
      guildId: GUILD,
      channelId: ALLOWED_CHANNEL,
      title: "Weekly games",
      description: null,
      queryText:
        "SELECT player, COUNT(*) AS games FROM match_participants GROUP BY player RENDER table",
    });
    const intent = await prisma.confirmationIntent.create({
      data: {
        kind: "report",
        serverId: GUILD,
        actorDiscordId: ACTOR,
        payload: JSON.stringify(payload),
        idempotencyKey: "foreign-channel-override-test",
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    await expect(
      confirmCreation({
        intentId: intent.id,
        overrides: { channelId: FOREIGN_CHANNEL },
        confirmer: {
          actorId: ACTOR,
          guildIds: [GUILD],
          resolvePermissions: () => Promise.resolve(rootPermissions()),
          ipAddress: null,
          userAgent: null,
          surface: "web",
        },
      }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Channel does not belong to that guild",
    });

    // Neither claimed nor created.
    expect(await prisma.report.count()).toBe(0);
    const stored = await prisma.confirmationIntent.findUniqueOrThrow({
      where: { id: intent.id },
    });
    expect(stored.consumedAt).toBeNull();
  });
});

describe("confirmCreation of a League Classic card", () => {
  test("refuses a card prepared before results were known to be missing", async () => {
    const payload = ConfirmationIntentPayloadSchema.parse({
      kind: "competition",
      guildId: GUILD,
      channelId: ALLOWED_CHANNEL,
      title: "Classic ladder",
      description: "Most games this month.",
      gameVariant: "CLASSIC",
      visibility: "INVITE_ONLY",
      dates: {
        type: "FIXED_DATES",
        startDate: new Date(Date.now() - 60_000),
        endDate: new Date(Date.now() + 86_400_000),
      },
      criteria: { type: "MOST_GAMES_PLAYED", queues: ["classic"] },
    });
    const intent = await prisma.confirmationIntent.create({
      data: {
        kind: "competition",
        serverId: GUILD,
        actorDiscordId: ACTOR,
        payload: JSON.stringify(payload),
        idempotencyKey: "stale-classic-card-test",
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    await expect(
      confirmCreation({
        intentId: intent.id,
        confirmer: {
          actorId: ACTOR,
          guildIds: [GUILD],
          resolvePermissions: () => Promise.resolve(rootPermissions()),
          ipAddress: null,
          userAgent: null,
          surface: "web",
        },
      }),
    ).resolves.toMatchObject({
      kind: "invalid_configuration",
      message: CLASSIC_UNSCORABLE_MESSAGE,
    });
    await expect(prisma.competition.count()).resolves.toBe(0);
  });
});
