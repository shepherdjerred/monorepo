import { vi } from "vitest";
import {
  CanonicalMatchRecordSchema,
  type DiscordAccountId,
  type DiscordGuildId,
} from "@scout-for-lol/data";
import type { RiotMatchId } from "@scout-for-lol/domain/identity/brands.ts";
import type { LeaguePuuid } from "@scout-for-lol/domain/identity/league-account.ts";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import type { UnscopedPrismaClient } from "#src/database/tenancy/unscoped.ts";
import type { fetchMatchData } from "#src/league/tasks/postmatch/match-data-fetcher.ts";
import { listStagingFiles } from "#src/report-lake/staging.ts";
import {
  createTestDatabase,
  testDatabaseModule,
} from "#src/testing/test-database.ts";

/**
 * Doubles for integration tests that run match archiving and history
 * recovery against real rows: an in-memory S3 transport keyed like the real
 * one, the archived canonical record read back from it, and the rows a test
 * resets and seeds.
 */

type SaveConfig = {
  matchId: RiotMatchId;
  assetType: string;
  extension: string;
  body: string;
  contentType: string;
};

/** Content-addressed puts into `objects`, and verified reads back from it. */
export function inMemoryS3(objects: Map<string, string>, bucket: string) {
  return {
    saveToS3: (config: SaveConfig) => {
      const body = config.body;
      const key = `games/${config.matchId}/${config.assetType}.${config.extension}`;
      objects.set(key, body);
      return Promise.resolve({
        key,
        digest: new Bun.CryptoHasher("sha256").update(body).digest("hex"),
        bytes: new TextEncoder().encode(body).byteLength,
        contentType: config.contentType,
        capturedAt: new Date().toISOString(),
        url: `s3://${bucket}/${key}`,
      });
    },
    readVerifiedRawObjectText: (args: { key: string }) => {
      const body = objects.get(args.key);
      return body === undefined
        ? Promise.reject(new Error(`No object at ${args.key}`))
        : Promise.resolve(body);
    },
  };
}

/** The archived canonical document, as a reader of `games/` parses it. */
export function archivedRecordIn(objects: ReadonlyMap<string, string>) {
  const [body] = [...objects.entries()]
    .filter(([key]) => key.endsWith("/match.json"))
    .map(([, value]) => value);
  if (body === undefined) throw new Error("Nothing was archived");
  return CanonicalMatchRecordSchema.parse(JSON.parse(body));
}

/** Every row a match-pipeline test writes, children first. */
export async function clearMatchPipelineRows(
  prisma: UnscopedPrismaClient,
): Promise<void> {
  await prisma.$transaction([
    prisma.matchNotificationIntent.deleteMany(),
    prisma.matchReportSnapshot.deleteMany(),
    prisma.matchResultEvidence.deleteMany(),
    prisma.matchTrackedAccount.deleteMany(),
    prisma.matchProcessingReceipt.deleteMany(),
    prisma.matchObservation.deleteMany(),
    prisma.matchEvidenceAdmission.deleteMany(),
    prisma.scoutClientCanonicalMatch.deleteMany(),
    prisma.scoutClientObservation.deleteMany(),
    prisma.scoutClientDevice.deleteMany(),
    prisma.scoutClientPairing.deleteMany(),
    prisma.account.deleteMany(),
    prisma.player.deleteMany(),
    prisma.user.deleteMany(),
  ]);
}

/** A tracked player in one guild with one North American account. */
export async function createTrackedPlayer(
  prisma: ExtendedPrismaClient,
  input: {
    readonly alias: string;
    readonly owner: DiscordAccountId;
    readonly guild: DiscordGuildId;
    readonly puuid: LeaguePuuid;
  },
): Promise<void> {
  const now = new Date();
  const shared = {
    alias: input.alias,
    serverId: input.guild,
    creatorDiscordId: input.owner,
    createdTime: now,
    updatedTime: now,
  };
  await prisma.player.create({
    data: {
      ...shared,
      discordId: input.owner,
      accounts: {
        create: { ...shared, puuid: input.puuid, region: "AMERICA_NORTH" },
      },
    },
  });
}

/** Every staged `matches` row (JSON Lines files) in a lake directory. */
export async function stagedMatchRows(lakeDir: string): Promise<unknown[]> {
  const files = await listStagingFiles(lakeDir, "matches");
  const texts = await Promise.all(
    files.map(async (file) => await Bun.file(file).text()),
  );
  return texts
    .flatMap((text) => text.split("\n"))
    .filter((line) => line.trim().length > 0)
    .map((line): unknown => JSON.parse(line));
}

export function setupMatchPipelineTestHarness(dbName: string, bucket: string) {
  const { prisma } = createTestDatabase(dbName);
  const io = {
    fetchMatch: vi.fn<typeof fetchMatchData>(),
    objects: new Map<string, string>(),
    lakeDir: "",
    render: vi.fn(() => Promise.resolve("rendered")),
  };
  const s3 = inMemoryS3(io.objects, bucket);

  vi.doMock(
    "#src/database/index.ts",
    async () => await testDatabaseModule(prisma),
  );
  vi.doMock("#src/evidence/recovery-gate.ts", () => ({
    evidenceRecoveryEnabled: () => true,
  }));
  vi.doMock("#src/configuration.ts", async (original) => {
    const actual = await original<{ default: object }>();
    return {
      ...actual,
      default: { ...actual.default, s3BucketName: bucket },
    };
  });
  vi.doMock("#src/report-lake/paths.ts", async (original) => ({
    ...(await original()),
    resolveLakeDir: () => io.lakeDir,
  }));
  vi.doMock("#src/storage/s3-helpers.ts", async (original) => ({
    ...(await original()),
    saveToS3: s3.saveToS3,
  }));
  vi.doMock("#src/report-store/s3-raw-source.ts", async (original) => ({
    ...(await original()),
    readVerifiedRawObjectText: s3.readVerifiedRawObjectText,
  }));
  vi.doMock("#src/storage/s3-client.ts", () => ({
    createS3Client: () => ({ destroy: vi.fn() }),
  }));
  vi.doMock("@temporalio/activity", async (original) => ({
    ...(await original()),
    Context: { current: () => ({ heartbeat: vi.fn() }) },
  }));
  vi.doMock("#src/league/tasks/postmatch/match-data-fetcher.ts", () => ({
    fetchMatchData: io.fetchMatch,
    fetchMatchTimeline: vi.fn(),
  }));
  vi.doMock("#src/discord/utils/guild-membership.ts", () => ({
    getActiveServerIds: vi.fn(),
  }));
  vi.doMock("#src/temporal/notification-lane/notification-render.ts", () => ({
    renderNotificationArtifact: io.render,
  }));

  return { prisma, io };
}
