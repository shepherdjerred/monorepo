import { afterEach, describe, expect, test, vi } from "vitest";
import {
  DiscordAccountIdSchema,
  DiscordGuildIdSchema,
} from "@scout-for-lol/data";
import type { User } from "#generated/prisma/client/index.js";

/**
 * Which servers and people see Clash. The rules under test keep a server with
 * the feature off from inheriting it from one that has it on.
 */

const ENABLED = DiscordGuildIdSchema.parse("100000000000000001");
const DISABLED = DiscordGuildIdSchema.parse("100000000000000002");
const DEV_FIXTURE = DiscordGuildIdSchema.parse("100000000000000003");
const NOT_INSTALLED = DiscordGuildIdSchema.parse("100000000000000004");

const mocks = vi.hoisted(() => ({
  isPolicyEnabled: vi.fn(),
  playerFindMany: vi.fn(),
  accountFindMany: vi.fn(),
  isDevGuildOverrideGuild: vi.fn(),
  installedGuildIdsAmong: vi.fn(),
  fetchUserGuildsForRequest: vi.fn(),
}));

vi.mock("#src/configuration/flags.ts", () => ({
  isPolicyEnabled: mocks.isPolicyEnabled,
}));
vi.mock("#src/database/tenancy/unscoped.ts", () => ({
  unscopedPrisma: {
    player: { findMany: mocks.playerFindMany },
    account: { findMany: mocks.accountFindMany },
  },
}));
vi.mock("#src/lib/discord-rest.ts", () => ({
  isDevGuildOverrideGuild: mocks.isDevGuildOverrideGuild,
}));
vi.mock("#src/lib/discord/installed-guilds.ts", () => ({
  installedGuildIdsAmong: mocks.installedGuildIdsAmong,
}));
vi.mock("#src/trpc/discord-upstream.ts", () => ({
  fetchUserGuildsForRequest: mocks.fetchUserGuildsForRequest,
}));

const {
  assertClashSurfaceEnabled,
  assertClashSurfaceEnabledForGuild,
  clashExploreEnabled,
  clashSnapshotEnabledGuildIds,
  clashSurfaceEnabledForPuuids,
  clashSurfaceStatus,
} = await import("#src/league/clash/access.ts");

const user: User = {
  discordId: DiscordAccountIdSchema.parse("200000000000000001"),
  discordUsername: "summoner",
  discordAvatar: null,
  discordAccessToken: null,
  discordRefreshToken: null,
  tokenExpiresAt: null,
  analyticsUserId: "00000000-0000-4000-8000-000000000001",
  createdAt: new Date(0),
  updatedAt: new Date(0),
  lastSeenAt: null,
};

function memberOf(...guildIds: string[]) {
  mocks.fetchUserGuildsForRequest.mockResolvedValue(
    guildIds.map((id) => ({ id, name: `Server ${id}`, icon: null })),
  );
}

function trackedIn(...serverIds: string[]) {
  mocks.accountFindMany.mockResolvedValue(
    serverIds.map((serverId) => ({ serverId })),
  );
}

mocks.isPolicyEnabled.mockImplementation(
  async (_policy: string, target: { server: string }) =>
    target.server === ENABLED,
);
mocks.isDevGuildOverrideGuild.mockImplementation(
  (guildId: string) => guildId === DEV_FIXTURE,
);
mocks.installedGuildIdsAmong.mockImplementation(
  async (guildIds: string[]) =>
    new Set(
      guildIds.filter((id) => id !== NOT_INSTALLED && id !== DEV_FIXTURE),
    ),
);

afterEach(() => {
  mocks.playerFindMany.mockReset();
  mocks.accountFindMany.mockReset();
  mocks.fetchUserGuildsForRequest.mockReset();
});

describe("a person's Clash status", () => {
  test("lists only the shared servers that have Clash on", async () => {
    memberOf(ENABLED, DISABLED, NOT_INSTALLED);
    expect(await clashSurfaceStatus(user)).toEqual({
      state: "available",
      guilds: [{ id: ENABLED, name: `Server ${ENABLED}`, icon: null }],
    });
  });

  test("tells a disabled feature apart from having no shared server", async () => {
    memberOf(DISABLED);
    expect(await clashSurfaceStatus(user)).toEqual({
      state: "feature_disabled",
      guilds: [],
    });
    memberOf(NOT_INSTALLED);
    expect(await clashSurfaceStatus(user)).toEqual({
      state: "no_shared_guild",
      guilds: [],
    });
  });

  test("honors the local dev-login server", async () => {
    memberOf(DEV_FIXTURE);
    expect(await clashSurfaceStatus(user)).toMatchObject({
      state: "available",
    });
  });
});

describe("asserting Clash access", () => {
  test("returns a scope for the signed-in person's own servers", async () => {
    memberOf(ENABLED, DISABLED);
    const scope = await assertClashSurfaceEnabled(user);
    expect(scope.userId).toBe(user.discordId);
    expect(scope.guildIds).toEqual([ENABLED, DISABLED]);
  });

  test("answers NOT_FOUND to a person or server without Clash", async () => {
    memberOf(DISABLED);
    await expect(assertClashSurfaceEnabled(user)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      assertClashSurfaceEnabledForGuild(DISABLED),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      assertClashSurfaceEnabledForGuild(ENABLED),
    ).resolves.toBeUndefined();
  });
});

test("snapshots cover only the tracked servers with Clash on", async () => {
  mocks.playerFindMany.mockResolvedValue([
    { serverId: DISABLED },
    { serverId: ENABLED },
  ]);
  expect(await clashSnapshotEnabledGuildIds()).toEqual([ENABLED]);
});

test("Explore offers Clash when any of the person's servers has it", async () => {
  expect(await clashExploreEnabled([DISABLED, ENABLED])).toBe(true);
  expect(await clashExploreEnabled([DISABLED])).toBe(false);
  expect(await clashExploreEnabled([])).toBe(false);
});

describe("Clash styling on a shared loading screen", () => {
  test("needs every server that tracks the players to have Clash on", async () => {
    trackedIn(ENABLED);
    expect(await clashSurfaceEnabledForPuuids(["puuid"])).toBe(true);
    trackedIn(ENABLED, DISABLED);
    expect(await clashSurfaceEnabledForPuuids(["puuid"])).toBe(false);
  });

  test("stays off when no server tracks the players", async () => {
    trackedIn();
    expect(await clashSurfaceEnabledForPuuids(["puuid"])).toBe(false);
    expect(await clashSurfaceEnabledForPuuids([])).toBe(false);
    expect(mocks.accountFindMany).toHaveBeenCalledTimes(1);
  });
});
