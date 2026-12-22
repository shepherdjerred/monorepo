import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startMediaTestPostgres } from "#testing/postgres.ts";
import { scanMediaLibrary } from "./library-scan.ts";

let cluster: Awaited<ReturnType<typeof startMediaTestPostgres>>;
let tempRoot: string;

const resolveSeverance = () =>
  Promise.resolve({ tmdbId: 95_396, title: "Severance", year: 2022 });

async function readMtime(filePath: string): Promise<number> {
  const info = await stat(filePath);
  return info.mtimeMs;
}

async function probeHevc(file: string) {
  const info = await stat(file);
  return {
    sizeBytes: BigInt(info.size),
    mtimeMs: Math.trunc(info.mtimeMs),
    videoCodec: "hevc",
    videoHeight: 2160,
  };
}

beforeAll(async () => {
  cluster = await startMediaTestPostgres();
  tempRoot = await mkdtemp(path.join(tmpdir(), "media-library-scan-pg-"));
});

afterAll(async () => {
  await rm(tempRoot, { recursive: true, force: true });
  if (cluster !== undefined) await cluster.close();
});

test("Wave 2B & 2C-2 migrations drop migration-wizard and recovery/legacy tables while keeping watch-history tables", async () => {
  const rows = await cluster.database.$queryRaw<{ table_name: string }[]>`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public'
  `;
  const tables = new Set(rows.map((row) => row.table_name));
  for (const dropped of [
    "MigrationCapture",
    "MigrationRecord",
    "SeerrRequestApproval",
    "AdoptionProposal",
    "MigrationBundle",
    "MigrationBundleCapture",
    "MigrationBundleReview",
    "RecoveryHold",
    "RecoveryReview",
    "RecoveryResponse",
    "RecoveryReleaseReceipt",
    "LegacyClaimKnowledge",
    "LegacyRequesterBinding",
    "PlexDeadlineValidation",
    "SubtitleReplacement",
    "SubtitleReplacementReview",
    "SubtitleReplacementReceipt",
  ]) {
    expect(tables.has(dropped), `${dropped} should be dropped`).toBe(false);
  }
  for (const kept of [
    "PlexHistoricalView",
    "PlexIdentityMapping",
    "PlaybackSession",
    "PlaybackSessionIdentity",
    "PlaybackCollector",
    "WatchState",
    "WatchObservationFence",
    "SubtitleAsset",
    "MediaSubtitlePolicyVersion",
  ]) {
    expect(tables.has(kept), `${kept} should remain`).toBe(true);
  }
  const procs = await cluster.database.$queryRaw<{ proname: string }[]>`
    SELECT p.proname
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
  `;
  const procNames = new Set(procs.map((row) => row.proname));
  for (const droppedProc of [
    "media_subtitle_automatic_authorization_valid_v1",
    "protect_subtitle_replacement",
    "protect_subtitle_replacement_review",
  ]) {
    expect(procNames.has(droppedProc), `${droppedProc} should be dropped`).toBe(
      false,
    );
  }
});

test("scanMediaLibrary adopts movies and TV episodes idempotently against PostgreSQL with zero file mutations", async () => {
  const db = cluster.database;
  await db.mediaRuntimeState.upsert({
    where: { id: "singleton" },
    create: { id: "singleton", mode: "active", recoveryEpoch: 4 },
    update: { mode: "active", recoveryEpoch: 4 },
  });

  const moviesRoot = path.join(tempRoot, "movies");
  const tvRoot = path.join(tempRoot, "tv");
  const movieDir = path.join(moviesRoot, "Dune (2021) {tmdb-438631}");
  const tvDir = path.join(tvRoot, "Severance (2022)", "Season 01");
  await Promise.all([
    mkdir(movieDir, { recursive: true }),
    mkdir(tvDir, { recursive: true }),
  ]);
  const moviePath = path.join(movieDir, "Dune (2021).mkv");
  const episodePath = path.join(tvDir, "Severance - S01E01-E02.mkv");
  await Promise.all([
    Bun.write(moviePath, "dune-video-bytes"),
    Bun.write(episodePath, "severance-s01e01-e02-bytes"),
  ]);
  const movieMtimeBefore = await readMtime(moviePath);

  const first = await scanMediaLibrary(db, {
    moviesRoot,
    tvRoot,
    resolveCatalog: resolveSeverance,
  });
  expect(first).toEqual({
    scannedFiles: 2,
    adoptedMovies: 1,
    adoptedEpisodes: 2,
    updatedAssets: 0,
    skippedFiles: [],
    errors: [],
  });

  const second = await scanMediaLibrary(db, {
    moviesRoot,
    tvRoot,
    resolveCatalog: resolveSeverance,
  });
  expect(second).toEqual({
    scannedFiles: 2,
    adoptedMovies: 0,
    adoptedEpisodes: 0,
    updatedAssets: 0,
    skippedFiles: [],
    errors: [],
  });

  expect(await db.libraryAsset.count()).toBe(2);
  expect(await db.assetCoverage.count()).toBe(3);
  expect(await readMtime(moviePath)).toBe(movieMtimeBefore);

  // Changing probed file facts updates the existing assets in place with zero duplicate rows.
  const third = await scanMediaLibrary(db, {
    moviesRoot,
    tvRoot,
    resolveCatalog: resolveSeverance,
    probeFile: probeHevc,
  });
  expect(third.adoptedMovies).toBe(0);
  expect(third.adoptedEpisodes).toBe(0);
  expect(third.updatedAssets).toBe(2);
  expect(await db.libraryAsset.count()).toBe(2);
  const movieAsset = await db.libraryAsset.findUniqueOrThrow({
    where: { path: moviePath },
  });
  expect(movieAsset.owned).toBe(true);
  expect(movieAsset.state).toBe("published");
  expect(movieAsset.ownershipEpoch).toBe(4);
  expect(movieAsset.properties).toMatchObject({
    videoCodec: "hevc",
    videoHeight: 2160,
  });
});
