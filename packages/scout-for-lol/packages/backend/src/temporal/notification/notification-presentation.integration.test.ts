import { afterAll, beforeEach, expect, test, vi } from "vitest";
import { EmbedBuilder } from "discord.js";
import { createTestDatabase } from "#src/testing/test-database.ts";
import { MatchNotificationIntentRecordSchema } from "#src/database/durable/intent-row.ts";
import {
  freezeNotificationMessage,
  confirmNotificationTip,
  prepareNotificationPresentation,
  settleNotificationTip,
  settleTerminalNotificationTips,
} from "#src/temporal/notification/notification-presentation.ts";
import { claimTip } from "#src/tips/tip-state.ts";
import { DiscordGuildIdSchema } from "@scout-for-lol/data";
import {
  DiscordAccountIdSchema,
  DiscordChannelIdSchema,
} from "@scout-for-lol/domain/identity/discord.ts";
import { NotificationIntentSchema } from "@scout-for-lol/domain/notifications/intent.ts";
import {
  upsertIntent,
  transitionIntent,
} from "#src/database/durable/intent-repository.ts";
import { expire } from "@scout-for-lol/domain/notifications/intent-transitions.ts";
import { supportContactRow } from "#src/support/discord.ts";

const { prisma } = createTestDatabase("notification-presentation");
const channelFetch = vi.hoisted(() => ({ fetchChannelForDelivery: vi.fn() }));
const selection = vi.hoisted(() => ({
  selectTip: vi.fn(async () => ({
    key: "scheduled-reports",
    flags: [],
    text: "Tip: schedule a report.",
  })),
}));
vi.mock("#src/discord/utils/channel.ts", () => ({
  fetchChannelForDelivery: channelFetch.fetchChannelForDelivery,
}));
vi.mock("#src/league/clash/access.ts", () => ({
  clashSurfaceEnabledForGuild: vi.fn(async () => false),
}));
vi.mock("#src/tips/tip-selection.ts", () => ({
  selectTip: selection.selectTip,
}));
beforeEach(async () => {
  await prisma.matchNotificationIntent.deleteMany();
  await prisma.notificationPresentation.deleteMany();
  await prisma.featureTipImpression.deleteMany();
  await prisma.supportTouchpoint.deleteMany();
  vi.clearAllMocks();
});
afterAll(async () => {
  await prisma.$disconnect();
});

function record(
  kind: "prematch" | "postmatch",
  suffix = "1",
  delivered = false,
  channelId = "100000000000000001",
) {
  return MatchNotificationIntentRecordSchema.parse({
    matchId: "NA1_9401",
    intent: {
      key: `${kind}-discord:NA1_9401:${suffix}`,
      kind,
      origin: { kind: "live" },
      target: { kind: "channel", channelId },
      attemptCount: 1,
      state: delivered
        ? {
            kind: "delivered",
            messageId: "100000000000000003",
            deliveredAt: "2026-10-01T00:00:00.000Z",
          }
        : { kind: "ready" },
      createdAt: "2026-10-01T00:00:00.000Z",
      freshnessDeadline: "2099-01-01T00:00:00.000Z",
    },
  });
}
const guildId = "100000000000000002";

test("new report presentations do not add a support action", async () => {
  const first = await freezeNotificationMessage(
    record("postmatch"),
    { content: "Report" },
    DiscordGuildIdSchema.parse(guildId),
    prisma,
  );

  expect(JSON.stringify(first)).not.toContain("support:contact:");
});

test("legacy report support actions stay frozen and deduplicate delivered metrics", async () => {
  const target = record("postmatch");
  const first = await freezeNotificationMessage(
    target,
    {
      content: "Report",
      components: [supportContactRow(target.matchId)],
    },
    DiscordGuildIdSchema.parse(guildId),
    prisma,
  );
  expect(JSON.stringify(first)).toContain("support:contact:NA1_9401");
  expect(await prisma.supportTouchpoint.count()).toBe(0);
  const retry = await freezeNotificationMessage(
    target,
    { content: "Changed report" },
    DiscordGuildIdSchema.parse(guildId),
    prisma,
  );
  expect(retry).toEqual(first);
  await confirmNotificationTip(record("postmatch", "1", true), prisma);
  await confirmNotificationTip(record("postmatch", "1", true), prisma);
  expect(
    await prisma.supportTouchpoint.findMany({
      select: { surface: true, action: true },
    }),
  ).toEqual([{ surface: "REPORT", action: "DELIVERED" }]);
});

test.each(["prematch", "postmatch"] as const)(
  "%s tips and furniture are frozen across retries and confirmed only after delivery",
  async (kind) => {
    const target = record(kind);
    const first = await freezeNotificationMessage(
      target,
      {
        content: "Original content",
        embeds: [new EmbedBuilder().setDescription("Original embed")],
      },
      DiscordGuildIdSchema.parse(guildId),
      prisma,
    );
    const retry = await freezeNotificationMessage(
      target,
      {
        content: "Changed content",
        embeds: [new EmbedBuilder().setDescription("Changed embed")],
      },
      DiscordGuildIdSchema.parse(guildId),
      prisma,
    );
    expect(JSON.stringify(retry)).toBe(JSON.stringify(first));
    expect(JSON.stringify(first)).toContain("Tip: schedule a report.");
    expect(selection.selectTip).toHaveBeenCalledTimes(1);
    const claimed = await prisma.featureTipImpression.findFirstOrThrow();
    expect(claimed.claimedAt).not.toBeNull();
    await confirmNotificationTip(target, prisma);
    const stillClaimed = await prisma.featureTipImpression.findFirstOrThrow();
    expect(stillClaimed.claimedAt).not.toBeNull();
    await confirmNotificationTip(record(kind, "1", true), prisma);
    const confirmed = await prisma.featureTipImpression.findFirstOrThrow();
    expect(confirmed.claimedAt).toBeNull();
  },
);

test("simultaneous targets claim a guild tip once", async () => {
  const results = await Promise.all(
    ["1", "2"].map(
      async (suffix) =>
        await freezeNotificationMessage(
          record("postmatch", suffix),
          { embeds: [new EmbedBuilder().setDescription("Match")] },
          DiscordGuildIdSchema.parse(guildId),
          prisma,
        ),
    ),
  );
  expect(
    results.filter((result) =>
      JSON.stringify(result).includes("Tip: schedule a report."),
    ),
  ).toHaveLength(1);
  expect(await prisma.featureTipImpression.count()).toBe(1);
  expect(await prisma.notificationPresentation.count()).toBe(2);
});

test("a failed snapshot validation rolls back both the claim and presentation", async () => {
  await expect(
    freezeNotificationMessage(
      record("postmatch"),
      {
        embeds: [
          { description: "Match", provider: { name: "unsupported furniture" } },
        ],
      },
      DiscordGuildIdSchema.parse(guildId),
      prisma,
    ),
  ).rejects.toThrow();
  expect(await prisma.featureTipImpression.count()).toBe(0);
  expect(await prisma.notificationPresentation.count()).toBe(0);
});

test("unknown attempts keep their claim; suppression releases it exactly once", async () => {
  const target = record("postmatch");
  await freezeNotificationMessage(
    target,
    { embeds: [new EmbedBuilder().setDescription("Match")] },
    DiscordGuildIdSchema.parse(guildId),
    prisma,
  );
  const unknown = NotificationIntentSchema.parse({
    ...target.intent,
    state: {
      kind: "unknown-delivery",
      attemptNonce: "attempt-1",
      observedAt: "2026-10-01T00:00:00.000Z",
    },
  });
  await prisma.$transaction(
    async (tx) => await settleNotificationTip(unknown, tx),
  );
  expect(await prisma.featureTipImpression.count()).toBe(1);
  const suppressed = NotificationIntentSchema.parse({
    ...target.intent,
    state: { kind: "suppressed", reason: "feature-disabled" },
  });
  await prisma.$transaction(
    async (tx) => await settleNotificationTip(suppressed, tx),
  );
  expect(await prisma.featureTipImpression.count()).toBe(0);
  expect(
    await claimTip(
      {
        serverId: DiscordGuildIdSchema.parse(guildId),
        tipKey: "scheduled-reports",
      },
      prisma,
    ),
  ).toBe(true);
  await prisma.$transaction(
    async (tx) => await settleNotificationTip(suppressed, tx),
  );
  expect(await prisma.featureTipImpression.count()).toBe(1);
});

test("the terminal sweep repairs a tip claim after an expiry committed independently", async () => {
  const target = record("postmatch");
  await upsertIntent(prisma, target);
  await freezeNotificationMessage(
    target,
    { embeds: [new EmbedBuilder().setDescription("Match")] },
    DiscordGuildIdSchema.parse(guildId),
    prisma,
  );
  await transitionIntent(prisma, {
    intentKey: target.intent.key,
    transition: expire,
  });
  expect(await prisma.featureTipImpression.count()).toBe(1);
  await settleTerminalNotificationTips(prisma);
  expect(await prisma.featureTipImpression.count()).toBe(0);
  await settleTerminalNotificationTips(prisma);
  expect(await prisma.featureTipImpression.count()).toBe(0);
});

const blockedChannel = DiscordChannelIdSchema.parse("100000000000000091");
const absentChannel = DiscordChannelIdSchema.parse("100000000000000094");
const blockedGuild = DiscordGuildIdSchema.parse("100000000000000092");
const otherGuild = DiscordGuildIdSchema.parse("100000000000000093");
const creator = DiscordAccountIdSchema.parse("200000000000000094");

async function resetBlockedChannels(): Promise<void> {
  await prisma.subscription.deleteMany({
    where: { channelId: { in: [blockedChannel, absentChannel] } },
  });
  await prisma.player.deleteMany({
    where: { serverId: { in: [blockedGuild, otherGuild] } },
  });
  await prisma.notificationPresentation.deleteMany({
    where: { serverId: { in: [blockedGuild, otherGuild] } },
  });
}

async function subscribe(
  serverId: typeof blockedGuild,
  channelId: typeof blockedChannel,
): Promise<void> {
  const player = await prisma.player.create({
    data: {
      alias: `notify-${serverId.slice(-2)}-${crypto.randomUUID().slice(0, 8)}`,
      serverId,
      creatorDiscordId: creator,
      createdTime: new Date(),
      updatedTime: new Date(),
    },
  });
  await prisma.subscription.create({
    data: {
      playerId: player.id,
      channelId,
      serverId,
      creatorDiscordId: creator,
      createdTime: new Date(),
      updatedTime: new Date(),
    },
  });
}

test("a postmatch channel records its guild presentation for guild-scoped preparation", async () => {
  await resetBlockedChannels();
  channelFetch.fetchChannelForDelivery.mockResolvedValue({
    guildId: blockedGuild,
  });

  const saved = await prepareNotificationPresentation(
    record("postmatch", "90", false, blockedChannel),
    prisma,
  );

  expect(saved?.serverId).toBe(blockedGuild);
  expect(saved?.clashEnabled).toBe(false);
  expect(saved?.guildPrematchArtifact).toBe(false);
});

test("a channel Discord will not show still gets its subscribed guild's prematch presentation", async () => {
  await resetBlockedChannels();
  channelFetch.fetchChannelForDelivery.mockRejectedValue({
    code: 50_001,
    message: "Missing Access",
  });
  await subscribe(blockedGuild, blockedChannel);

  const saved = await prepareNotificationPresentation(
    record("prematch", "91", false, blockedChannel),
    prisma,
  );

  expect(saved?.serverId).toBe(blockedGuild);
  expect(saved?.guildPrematchArtifact).toBe(true);
});

test.each([
  { code: 10_004, message: "Unknown Guild" },
  { code: 0, message: "Discord unavailable" },
])("prematch presentation propagates $message", async (error) => {
  channelFetch.fetchChannelForDelivery.mockRejectedValue(error);
  await expect(
    prepareNotificationPresentation(
      record("prematch", "96", false, absentChannel),
      prisma,
    ),
  ).rejects.toBe(error);
});

test("Missing Access with no subscription leaves the prematch presentation unset", async () => {
  await resetBlockedChannels();
  channelFetch.fetchChannelForDelivery.mockRejectedValue({
    code: 50_001,
    message: "Missing Access",
  });

  await expect(
    prepareNotificationPresentation(
      record("prematch", "94", false, absentChannel),
      prisma,
    ),
  ).resolves.toBeNull();
});

test("subscriptions for one channel in two guilds fail loudly", async () => {
  await resetBlockedChannels();
  channelFetch.fetchChannelForDelivery.mockRejectedValue({
    code: 50_001,
    message: "Missing Access",
  });
  await subscribe(blockedGuild, blockedChannel);
  await subscribe(otherGuild, blockedChannel);

  await expect(
    prepareNotificationPresentation(
      record("prematch", "95", false, blockedChannel),
      prisma,
    ),
  ).rejects.toThrow("subscriptions in 2 guilds");
});
