import { afterAll, beforeEach, describe, expect, test } from "vitest";
import {
  testAccountId,
  testGuildId,
  testScoutUserId,
} from "#src/testing/test-ids.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import {
  completeInstallAttribution,
  mintInstallAttributionToken,
  reconcilePendingInstallAttribution,
  restoreRetiredInstallAttribution,
  retirePendingInstallAttribution,
} from "#src/analytics/install-attribution.ts";
import { createAnalyticsFixture } from "#src/testing/analytics-fixture.ts";

const { prisma } = createTestDatabase("install-attribution-test");
const SERVER_ID = testGuildId("770");
const INSTALLER_DISCORD_ID = testAccountId("771");
const INSTALLER = testScoutUserId(INSTALLER_DISCORD_ID);
const OTHER_USER_DISCORD_ID = testAccountId("772");
const OTHER_USER = testScoutUserId(OTHER_USER_DISCORD_ID);

const T0 = new Date("2026-08-22T12:00:00Z");
const T_PLUS_30S = new Date("2026-08-22T12:00:30Z");
const T_PLUS_1M = new Date("2026-08-22T12:01:00Z");
const T_PLUS_5M = new Date("2026-08-22T12:05:00Z");
const T_PLUS_6M = new Date("2026-08-22T12:06:00Z");
const T_PLUS_7M = new Date("2026-08-22T12:07:00Z");
const T_PLUS_20M = new Date("2026-08-22T12:20:00Z");

async function seedInstall(options?: {
  analyticsLifecycleTracked?: boolean;
  installedAt?: Date;
}) {
  return prisma.guildInstall.create({
    data: {
      serverId: SERVER_ID,
      serverName: "Attribution fixture",
      ownerDiscordId: INSTALLER,
      addedByDiscordId: INSTALLER,
      memberCount: 25,
      installedAt: options?.installedAt ?? T_PLUS_1M,
      analyticsLifecycleTracked: options?.analyticsLifecycleTracked ?? true,
    },
  });
}

async function mint(now: Date = T0) {
  return mintInstallAttributionToken(
    { userId: INSTALLER, surface: "guild_picker" },
    { db: prisma, now },
  );
}

beforeEach(async () => {
  await prisma.installAttributionToken.deleteMany();
  await prisma.guildInstall.deleteMany();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("mintInstallAttributionToken", () => {
  test("persists a single-use token with a 15-minute TTL", async () => {
    const token = await mint();
    const row = await prisma.installAttributionToken.findUniqueOrThrow({
      where: { token },
    });
    expect(row.userId).toBe(INSTALLER);
    expect(row.surface).toBe("guild_picker");
    expect(row.consumedAt).toBeNull();
    expect(row.expiresAt).toEqual(new Date(T0.getTime() + 15 * 60 * 1000));
  });

  test("prunes long-dead tokens on mint", async () => {
    const ancient = await mint(new Date("2026-08-01T00:00:00Z"));
    await mint(T0);
    const gone = await prisma.installAttributionToken.findUnique({
      where: { token: ancient },
    });
    expect(gone).toBeNull();
  });
});

describe("completeInstallAttribution", () => {
  test("emits a fresh Pinterest source only after a verified completion and gateway install", async () => {
    await seedInstall();
    const token = await mint();
    const { analytics, capture } = createAnalyticsFixture();
    await completeInstallAttribution(
      {
        state: token,
        guildId: SERVER_ID,
        userId: INSTALLER,
        touch: {
          source: "pinterest",
          observedAt: T0.getTime(),
        },
      },
      { db: prisma, analytics, now: T_PLUS_5M },
    );
    expect(capture).toHaveBeenCalledWith(expect.anything(), {
      event: "guild_install_attributed",
      properties: {
        attribution_surface: "guild_picker",
        attribution_timing: "after_gateway",
        utm_source: "pinterest",
        pinterest_attribution_version: 1,
      },
    });
  });

  test("does not retain the source for delayed gateway reconciliation", async () => {
    const token = await mint();
    const { analytics, capture } = createAnalyticsFixture();
    await completeInstallAttribution(
      {
        state: token,
        guildId: SERVER_ID,
        userId: INSTALLER,
        touch: {
          source: "pinterest",
          observedAt: T0.getTime(),
        },
      },
      { db: prisma, analytics, now: T_PLUS_5M },
    );
    await seedInstall();
    await reconcilePendingInstallAttribution(SERVER_ID, {
      db: prisma,
      analytics,
      now: T_PLUS_6M,
    });
    expect(capture).toHaveBeenCalledWith(expect.anything(), {
      event: "guild_install_attributed",
      properties: {
        attribution_surface: "guild_picker",
        attribution_timing: "before_gateway",
      },
    });
  });

  test("attributes when the gateway already created the install", async () => {
    const install = await seedInstall();
    const token = await mint();
    const { analytics, capture } = createAnalyticsFixture();

    const result = await completeInstallAttribution(
      { state: token, guildId: SERVER_ID, userId: INSTALLER },
      { db: prisma, analytics, now: T_PLUS_5M },
    );

    expect(result).toEqual({
      outcome: "attributed",
      guildId: SERVER_ID,
      surface: "guild_picker",
    });
    const updated = await prisma.guildInstall.findUniqueOrThrow({
      where: { serverId: SERVER_ID },
    });
    expect(updated.attributedAt).toEqual(T_PLUS_5M);
    expect(updated.attributionSurface).toBe("guild_picker");
    const tokenRow = await prisma.installAttributionToken.findUniqueOrThrow({
      where: { token },
    });
    expect(tokenRow.consumedAt).toEqual(T_PLUS_5M);
    expect(tokenRow.reconciledAt).toEqual(T_PLUS_5M);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith(
      expect.objectContaining({
        analyticsInstallationId: install.analyticsInstallationId,
      }),
      {
        event: "guild_install_attributed",
        properties: {
          attribution_surface: "guild_picker",
          attribution_timing: "after_gateway",
        },
      },
    );
  });

  test("returns pending and stores the guild when the browser beats the gateway", async () => {
    const token = await mint();
    const { analytics, capture } = createAnalyticsFixture();

    const result = await completeInstallAttribution(
      { state: token, guildId: SERVER_ID, userId: INSTALLER },
      { db: prisma, analytics, now: T_PLUS_5M },
    );

    expect(result.outcome).toBe("pending");
    expect(capture).not.toHaveBeenCalled();
    const tokenRow = await prisma.installAttributionToken.findUniqueOrThrow({
      where: { token },
    });
    expect(tokenRow.guildId).toBe(SERVER_ID);
    expect(tokenRow.consumedAt).toEqual(T_PLUS_5M);
    expect(tokenRow.reconciledAt).toBeNull();
  });

  test("rejects an expired token", async () => {
    const token = await mint(T0);
    const { analytics, capture } = createAnalyticsFixture();

    const result = await completeInstallAttribution(
      { state: token, guildId: SERVER_ID, userId: INSTALLER },
      { db: prisma, analytics, now: T_PLUS_20M },
    );

    expect(result).toEqual({ outcome: "invalid" });
    expect(capture).not.toHaveBeenCalled();
  });

  test("rejects a replayed token", async () => {
    await seedInstall();
    const token = await mint();
    const { analytics } = createAnalyticsFixture();

    await completeInstallAttribution(
      { state: token, guildId: SERVER_ID, userId: INSTALLER },
      { db: prisma, analytics, now: T_PLUS_5M },
    );
    const replay = await completeInstallAttribution(
      { state: token, guildId: SERVER_ID, userId: INSTALLER },
      { db: prisma, analytics, now: T_PLUS_5M },
    );

    expect(replay).toEqual({ outcome: "invalid" });
  });

  test("rejects a token bound to a different user", async () => {
    const token = await mint();
    const { analytics } = createAnalyticsFixture();

    const result = await completeInstallAttribution(
      { state: token, guildId: SERVER_ID, userId: OTHER_USER },
      { db: prisma, analytics, now: T_PLUS_5M },
    );

    expect(result).toEqual({ outcome: "invalid" });
  });

  test("burns the token on cancel without emitting", async () => {
    const token = await mint();
    const { analytics, capture } = createAnalyticsFixture();

    const result = await completeInstallAttribution(
      { state: token, guildId: undefined, userId: INSTALLER },
      { db: prisma, analytics, now: T_PLUS_5M },
    );

    expect(result).toEqual({ outcome: "cancelled" });
    expect(capture).not.toHaveBeenCalled();
    const replay = await completeInstallAttribution(
      { state: token, guildId: SERVER_ID, userId: INSTALLER },
      { db: prisma, analytics, now: T_PLUS_5M },
    );
    expect(replay).toEqual({ outcome: "invalid" });
  });

  test.each([
    [
      "an install that predates the token",
      { installedAt: new Date("2026-08-01T00:00:00Z") },
    ],
    ["a historical backfill", { analyticsLifecycleTracked: false }],
  ])("refuses to attribute %s", async (_description, installOptions) => {
    await seedInstall(installOptions);
    const token = await mint();
    const { analytics, capture } = createAnalyticsFixture();

    const result = await completeInstallAttribution(
      { state: token, guildId: SERVER_ID, userId: INSTALLER },
      { db: prisma, analytics, now: T_PLUS_5M },
    );

    expect(result.outcome).toBe("already_installed");
    expect(capture).not.toHaveBeenCalled();
    const untouched = await prisma.guildInstall.findUniqueOrThrow({
      where: { serverId: SERVER_ID },
    });
    expect(untouched.attributedAt).toBeNull();
  });
});

describe("completeInstallAttribution entry attribution", () => {
  test("emits sanitized first-touch entry attribution (ChatGPT / Google / UTMs) on guild_install_attributed", async () => {
    await seedInstall();
    const token = await mint();
    const { analytics, capture } = createAnalyticsFixture();
    await completeInstallAttribution(
      {
        state: token,
        guildId: SERVER_ID,
        userId: INSTALLER,
        touch: {
          observedAt: T0.getTime(),
          entryReferrerDomain: "https://chatgpt.com/c/private-thread",
          utmSource: "ChatGPT",
          utmMedium: "ai_search",
          utmCampaign: "spring_launch",
        },
      },
      { db: prisma, analytics, now: T_PLUS_5M },
    );
    expect(capture).toHaveBeenCalledWith(expect.anything(), {
      event: "guild_install_attributed",
      properties: {
        attribution_surface: "guild_picker",
        attribution_timing: "after_gateway",
        entry_referrer_domain: "chatgpt.com",
        utm_source: "chatgpt",
        utm_medium: "ai_search",
        utm_campaign: "spring_launch",
      },
    });
  });

  test("strips discord.com referrers and PII tokens while still completing install attribution", async () => {
    await seedInstall();
    const token = await mint();
    const { analytics, capture } = createAnalyticsFixture();
    const result = await completeInstallAttribution(
      {
        state: token,
        guildId: SERVER_ID,
        userId: INSTALLER,
        touch: {
          observedAt: T0.getTime(),
          entryReferrerDomain: "https://discord.com/oauth2/authorize",
          utmSource: "player@example.com",
          utmMedium: "organic",
        },
      },
      { db: prisma, analytics, now: T_PLUS_5M },
    );
    expect(result.outcome).toBe("attributed");
    expect(capture).toHaveBeenCalledWith(expect.anything(), {
      event: "guild_install_attributed",
      properties: {
        attribution_surface: "guild_picker",
        attribution_timing: "after_gateway",
        utm_medium: "organic",
      },
    });
  });
});

async function consumePending(token: string) {
  const { analytics } = createAnalyticsFixture();
  await completeInstallAttribution(
    { state: token, guildId: SERVER_ID, userId: INSTALLER },
    { db: prisma, analytics, now: T_PLUS_1M },
  );
}

describe("reconcilePendingInstallAttribution", () => {
  test("completes a pending attribution once the gateway catches up", async () => {
    const token = await mint();
    await consumePending(token);
    const install = await seedInstall({ installedAt: T_PLUS_5M });
    const { analytics, capture } = createAnalyticsFixture();

    await reconcilePendingInstallAttribution(SERVER_ID, {
      db: prisma,
      analytics,
      now: T_PLUS_5M,
    });

    const updated = await prisma.guildInstall.findUniqueOrThrow({
      where: { serverId: SERVER_ID },
    });
    expect(updated.attributedAt).toEqual(T_PLUS_5M);
    expect(updated.attributionSurface).toBe("guild_picker");
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith(
      expect.objectContaining({
        analyticsInstallationId: install.analyticsInstallationId,
      }),
      {
        event: "guild_install_attributed",
        properties: {
          attribution_surface: "guild_picker",
          attribution_timing: "before_gateway",
        },
      },
    );
  });

  test("emits exactly one event when both sides run", async () => {
    const token = await mint();
    await consumePending(token);
    await seedInstall({ installedAt: T_PLUS_5M });
    const { analytics, capture } = createAnalyticsFixture();

    await reconcilePendingInstallAttribution(SERVER_ID, {
      db: prisma,
      analytics,
      now: T_PLUS_5M,
    });
    await reconcilePendingInstallAttribution(SERVER_ID, {
      db: prisma,
      analytics,
      now: T_PLUS_5M,
    });

    expect(capture).toHaveBeenCalledTimes(1);
  });

  test("ignores tokens older than the reconcile window", async () => {
    const token = await mint();
    await consumePending(token);
    await seedInstall({ installedAt: T_PLUS_5M });
    const { analytics, capture } = createAnalyticsFixture();

    await reconcilePendingInstallAttribution(SERVER_ID, {
      db: prisma,
      analytics,
      now: new Date("2026-08-25T12:00:00Z"),
    });

    expect(capture).not.toHaveBeenCalled();
  });

  test("does nothing when no pending token names the guild", async () => {
    await seedInstall();
    const { analytics, capture } = createAnalyticsFixture();

    await reconcilePendingInstallAttribution(SERVER_ID, {
      db: prisma,
      analytics,
      now: T_PLUS_5M,
    });

    expect(capture).not.toHaveBeenCalled();
  });
});

describe("historical attribution retirement", () => {
  test("restores only the tokens claimed by one historical reconciliation", async () => {
    const token = await mint();
    await consumePending(token);

    const retirement = await retirePendingInstallAttribution(SERVER_ID, {
      db: prisma,
      now: T_PLUS_5M,
    });
    await expect(
      prisma.installAttributionToken.findUniqueOrThrow({ where: { token } }),
    ).resolves.toMatchObject({ reconciledAt: T_PLUS_5M });

    await restoreRetiredInstallAttribution(retirement, { db: prisma });

    await expect(
      prisma.installAttributionToken.findUniqueOrThrow({ where: { token } }),
    ).resolves.toMatchObject({ reconciledAt: null });
  });

  test("restores only the newest token while surplus tokens stay retired", async () => {
    const olderToken = await mint();
    const newestToken = await mint(T_PLUS_30S);
    await consumePending(olderToken);
    await consumePending(newestToken);

    const retirement = await retirePendingInstallAttribution(SERVER_ID, {
      db: prisma,
      now: T_PLUS_5M,
    });
    const newestRow = await prisma.installAttributionToken.findUniqueOrThrow({
      where: { token: newestToken },
    });
    expect(retirement.tokenIds).toEqual([newestRow.id]);

    await restoreRetiredInstallAttribution(retirement, { db: prisma });

    await expect(
      prisma.installAttributionToken.findUniqueOrThrow({
        where: { token: olderToken },
      }),
    ).resolves.toMatchObject({ reconciledAt: T_PLUS_5M });
    await expect(
      prisma.installAttributionToken.findUniqueOrThrow({
        where: { token: newestToken },
      }),
    ).resolves.toMatchObject({ reconciledAt: null });
  });

  test("retires restored tokens without consuming a later reinstall", async () => {
    const restoredToken = await mint();
    await consumePending(restoredToken);
    const retirement = await retirePendingInstallAttribution(SERVER_ID, {
      db: prisma,
      now: T_PLUS_5M,
    });

    const laterReinstallToken = await mint(T_PLUS_30S);
    const newerToken = await mint(T_PLUS_5M);
    const { analytics } = createAnalyticsFixture();
    await completeInstallAttribution(
      { state: newerToken, guildId: SERVER_ID, userId: INSTALLER },
      { db: prisma, analytics, now: T_PLUS_6M },
    );
    await completeInstallAttribution(
      {
        state: laterReinstallToken,
        guildId: SERVER_ID,
        userId: INSTALLER,
      },
      { db: prisma, analytics, now: T_PLUS_7M },
    );
    await restoreRetiredInstallAttribution(retirement, { db: prisma });
    await seedInstall({ installedAt: T_PLUS_5M });

    await reconcilePendingInstallAttribution(SERVER_ID, {
      db: prisma,
      analytics,
      now: T_PLUS_6M,
    });

    await expect(
      prisma.installAttributionToken.findMany({
        where: { token: { in: [restoredToken, newerToken] } },
        select: { reconciledAt: true },
      }),
    ).resolves.toEqual([
      { reconciledAt: T_PLUS_6M },
      { reconciledAt: T_PLUS_6M },
    ]);
    await expect(
      prisma.installAttributionToken.findUniqueOrThrow({
        where: { token: laterReinstallToken },
      }),
    ).resolves.toMatchObject({ reconciledAt: null });
  });
});
