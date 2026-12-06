import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, vi } from "vitest";
import {
  COMPETITIVE_PROGRESSION_CATALOG_VERSION,
  HallSettingsSchema,
  type DiscordAccountId,
  type DiscordChannelId,
  type DiscordGuildId,
  type HallQueueFamilyId,
  type HallRecordId,
  type RawMatch,
} from "@scout-for-lol/data";
import { IsoInstantSchema } from "@scout-for-lol/domain/identity/brands.ts";
import type { LeaguePuuid } from "@scout-for-lol/domain/identity/league-account.ts";
import { PlatformRouteSchema } from "@scout-for-lol/domain/identity/routes.ts";
import {
  createTestDatabase,
  dropTestDatabase,
  testDatabaseModule,
} from "#src/testing/test-database.ts";

export type HallTrackedPlayerSeed = {
  readonly alias: string;
  readonly puuid: LeaguePuuid;
  readonly createdTime: Date;
};

export type HallIntegrationHarnessOptions = {
  readonly dbName: string;
  readonly lakeDirPrefix: string;
  readonly guildId: DiscordGuildId;
  readonly actorDiscordId: DiscordAccountId;
  readonly channelId: DiscordChannelId | null;
  readonly enabledQueueFamilies: readonly HallQueueFamilyId[];
  readonly enabledRecords: readonly HallRecordId[];
  readonly players: readonly HallTrackedPlayerSeed[];
  readonly reuseActiveBaseline?: boolean;
  readonly onBeforeEach?: () => void;
};

/**
 * Shared test harness for Hall of Fame integration suites: creates an isolated
 * test database and temp lake directory, mocks database/flags/recovery/lake
 * seams via `vi.doMock`, seeds tracked players and Hall settings before each
 * test, and runs an initial baseline rebuild.
 *
 * Call at top level before dynamically importing any other modules that depend
 * on the mocked seams.
 */
export async function createHallIntegrationHarness(
  options: HallIntegrationHarnessOptions,
) {
  const { prisma, dbPath } = createTestDatabase(options.dbName);
  const io = { lakeDir: "" };

  vi.doMock(
    "#src/database/index.ts",
    async () => await testDatabaseModule(prisma),
  );
  vi.doMock("#src/configuration/flags.ts", async (original) => ({
    ...(await original<Record<string, unknown>>()),
    isPolicyEnabled: (name: string) =>
      Promise.resolve(name === "hall_of_fame_enabled"),
  }));
  vi.doMock("#src/evidence/recovery-gate.ts", () => ({
    evidenceRecoveryEnabled: () => true,
  }));
  vi.doMock("#src/report-lake/paths.ts", async (original) => ({
    ...(await original<Record<string, unknown>>()),
    resolveLakeDir: () => io.lakeDir,
  }));

  const { evaluateHallMatch } =
    await import("#src/progression/hall/evaluate-match.ts");
  const { lockHallRecords, runHallBaseline } =
    await import("#src/progression/hall/baseline.ts");
  const { requestFullHallBaseline, updateHallSettings } =
    await import("#src/progression/hall/settings.ts");
  const { observeMatch } =
    await import("#src/database/durable/observation-repository.ts");
  const { writeMatchStagingFile } = await import("#src/report-lake/staging.ts");

  async function recordObservation(
    match: RawMatch,
    deliveryMode: "live" | "silent-backfill" = "live",
  ): Promise<void> {
    await observeMatch(prisma, {
      matchId: match.metadata.matchId,
      platformRoute: PlatformRouteSchema.parse("NA1"),
      policy: "FULL",
      deliveryMode,
      matchDataSource: "RIOT",
      owner: { kind: "temporal-v2" },
      promotion: null,
      gameCreatedAt: IsoInstantSchema.parse(
        new Date(match.info.gameCreation).toISOString(),
      ),
      observedAt: IsoInstantSchema.parse(
        new Date(match.info.gameEndTimestamp).toISOString(),
      ),
      artifacts: { match: null, timeline: null },
    });
  }

  async function createTrackedPlayer(player: HallTrackedPlayerSeed) {
    const shared = {
      alias: player.alias,
      serverId: options.guildId,
      creatorDiscordId: options.actorDiscordId,
      createdTime: player.createdTime,
      updatedTime: player.createdTime,
    };
    await prisma.player.create({
      data: {
        ...shared,
        accounts: {
          create: { ...shared, puuid: player.puuid, region: "AMERICA_NORTH" },
        },
      },
    });
  }

  async function rebuildHall(onProgress?: (rows: number) => void) {
    const request = await requestFullHallBaseline(prisma, {
      guildId: options.guildId,
      actorDiscordId: options.actorDiscordId,
      stage: "beta",
      ...(options.reuseActiveBaseline === undefined
        ? {}
        : { reuseActive: options.reuseActiveBaseline }),
    });
    if (request === null) throw new Error("Expected enabled Hall cells");
    await runHallBaseline(
      { stage: "beta", guildId: options.guildId, revision: request.revision },
      onProgress,
    );
    return request;
  }

  beforeEach(async () => {
    options.onBeforeEach?.();
    io.lakeDir = await mkdtemp(path.join(tmpdir(), options.lakeDirPrefix));
    await prisma.$transaction([
      prisma.matchNotificationIntent.deleteMany(),
      prisma.matchObservation.deleteMany(),
      prisma.hallSettings.deleteMany(),
      prisma.account.deleteMany(),
      prisma.player.deleteMany(),
    ]);
    for (const player of options.players) {
      await createTrackedPlayer(player);
    }
    await updateHallSettings(prisma, {
      settings: HallSettingsSchema.parse({
        guildId: options.guildId,
        catalogVersion: COMPETITIVE_PROGRESSION_CATALOG_VERSION,
        channelId: options.channelId,
        enabledQueueFamilies: [...options.enabledQueueFamilies],
        enabledRecords: [...options.enabledRecords],
      }),
      actorDiscordId: options.actorDiscordId,
      stage: "beta",
    });
    await rebuildHall();
  });

  afterEach(async () => {
    await rm(io.lakeDir, { recursive: true, force: true });
  });

  afterAll(async () => {
    await dropTestDatabase(prisma, dbPath);
  });

  return {
    prisma,
    io,
    evaluateHallMatch,
    lockHallRecords,
    runHallBaseline,
    requestFullHallBaseline,
    writeMatchStagingFile,
    recordObservation,
    rebuildHall,
  };
}
