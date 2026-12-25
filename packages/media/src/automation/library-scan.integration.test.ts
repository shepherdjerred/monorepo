import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { z } from "zod";
import { CredentialCipher } from "#application/security.ts";
import { createCatalogActivities } from "#automation/reconciliation/catalog.ts";
import { createAutomationTestContext } from "#testing/automation.ts";
import { startMediaTestPostgres } from "#testing/postgres.ts";
import { scanMediaLibrary } from "#testing/library-scan.ts";

let cluster: Awaited<ReturnType<typeof startMediaTestPostgres>>;
let tempRoot: string;

const resolveSeverance = () =>
  Promise.resolve({ tmdbId: 95_396, title: "Severance", year: 2022 });

const resolveSilo = () =>
  Promise.resolve({ tmdbId: 125_988, title: "Silo", year: 2023 });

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
    removedFiles: 0,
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
    removedFiles: 0,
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
  // Installed subtitles are bound to the version, which only a new file changes.
  expect(movieAsset.version).toBe(0);

  await Bun.write(moviePath, "a-replacement-of-another-size");
  await scanMediaLibrary(db, {
    moviesRoot,
    tvRoot,
    resolveCatalog: resolveSeverance,
    probeFile: probeHevc,
  });
  expect(
    await db.libraryAsset.findUniqueOrThrow({ where: { path: moviePath } }),
  ).toMatchObject({ version: 1 });
});

test("re-scanning preserves managed asset properties and catalog refresh reuses scanned season/episode rows", async () => {
  const db = cluster.database;
  await db.mediaRuntimeState.upsert({
    where: { id: "singleton" },
    create: { id: "singleton", mode: "active", recoveryEpoch: 4 },
    update: { mode: "active", recoveryEpoch: 4 },
  });

  const subRoot = path.join(tempRoot, "preserve-and-dedupe");
  const moviesRoot = path.join(subRoot, "movies");
  const tvRoot = path.join(subRoot, "tv");
  const movieDir = path.join(moviesRoot, "Arrival (2016) {tmdb-329865}");
  const tvDir = path.join(tvRoot, "Silo (2023)", "Season 01");
  await Promise.all([
    mkdir(movieDir, { recursive: true }),
    mkdir(tvDir, { recursive: true }),
  ]);
  const moviePath = path.join(movieDir, "Arrival (2016).mkv");
  const episodePath = path.join(tvDir, "Silo - S01E01.mkv");
  await Promise.all([
    Bun.write(moviePath, "arrival-video-bytes"),
    Bun.write(episodePath, "silo-s01e01-bytes"),
  ]);

  const initial = await scanMediaLibrary(db, {
    moviesRoot,
    tvRoot,
    resolveCatalog: resolveSilo,
  });
  expect(initial.adoptedMovies).toBe(1);
  expect(initial.adoptedEpisodes).toBe(1);

  // Attach managed acquisition properties (releaseId + resolvedEvidence) to the movie asset.
  const seededMovieAsset = await db.libraryAsset.findUniqueOrThrow({
    where: { path: moviePath },
  });
  const seededProperties = z
    .record(z.string(), z.json())
    .parse(seededMovieAsset.properties);
  await db.libraryAsset.update({
    where: { id: seededMovieAsset.id },
    data: {
      properties: {
        ...seededProperties,
        releaseId: "rel-managed-123",
        resolvedEvidence: {
          schemaVersion: 1,
          quality: "Remux-2160p",
          score: 1850,
        },
      },
    },
  });

  // Re-scanning with new probed facts must merge and preserve releaseId + resolvedEvidence.
  await scanMediaLibrary(db, {
    moviesRoot,
    tvRoot,
    resolveCatalog: resolveSilo,
    probeFile: probeHevc,
  });
  const rescannedAsset = await db.libraryAsset.findUniqueOrThrow({
    where: { path: moviePath },
  });
  expect(rescannedAsset.properties).toMatchObject({
    releaseId: "rel-managed-123",
    resolvedEvidence: {
      schemaVersion: 1,
      quality: "Remux-2160p",
      score: 1850,
    },
    videoCodec: "hevc",
    videoHeight: 2160,
  });
  const versionAfterMerge = rescannedAsset.version;
  // Repeat scan with identical facts must not bump version.
  const repeat = await scanMediaLibrary(db, {
    moviesRoot,
    tvRoot,
    resolveCatalog: resolveSilo,
    probeFile: probeHevc,
  });
  expect(repeat.updatedAssets).toBe(0);
  const afterRepeat = await db.libraryAsset.findUniqueOrThrow({
    where: { path: moviePath },
  });
  expect(afterRepeat.version).toBe(versionAfterMerge);

  // Capture scanned placeholder season/episode rows before catalog refresh.
  const series = await db.mediaItem.findUniqueOrThrow({
    where: { kind_tmdbId: { kind: "series", tmdbId: 125_988 } },
  });
  const scannedSeason = await db.mediaItem.findFirstOrThrow({
    where: { kind: "season", parentId: series.id, seasonNumber: 1 },
  });
  const scannedEpisode = await db.mediaItem.findFirstOrThrow({
    where: {
      kind: "episode",
      parentId: scannedSeason.id,
      seasonNumber: 1,
      episodeNumber: 1,
    },
  });
  expect(scannedSeason.tmdbId).toBeNull();
  expect(scannedEpisode.tmdbId).toBeNull();

  // Run TMDB catalog refresh for Silo and verify existing season/episode rows are reused in place.
  const cipher = new CredentialCipher(randomBytes(32).toString("base64"));
  const ctx = createAutomationTestContext(db, cipher, async (url) => {
    if (url.pathname.endsWith("/search/tv"))
      return Response.json({ results: [] });
    if (url.pathname.endsWith("/alternative_titles"))
      return Response.json({ id: 125_988, results: [] });
    if (url.pathname.endsWith("/external_ids"))
      return Response.json({ id: 125_988, imdb_id: "tt14688458", tvdb_id: 1 });
    if (url.pathname.endsWith("/tv/125988"))
      return Response.json({
        id: 125_988,
        name: "Silo",
        original_name: "Silo",
        overview: "Underground silo.",
        first_air_date: "2023-05-05",
        poster_path: null,
        backdrop_path: null,
        original_language: "en",
        status: "Returning Series",
        seasons: [
          { id: 901_001, season_number: 1, episode_count: 1, name: "Season 1" },
        ],
      });
    if (url.pathname.endsWith("/tv/125988/season/1"))
      return Response.json({
        episodes: [
          {
            id: 901_101,
            name: "Freedom Day",
            overview: "",
            season_number: 1,
            episode_number: 1,
            air_date: "2023-05-05",
            runtime: 60,
          },
        ],
      });
    throw new Error(`Unexpected TMDB endpoint: ${url.pathname}`);
  });
  const op = await db.operation.create({
    data: {
      kind: "refresh_catalog",
      targetId: series.id,
      payload: { mediaId: series.id, cursor: null },
    },
  });
  const catalog = createCatalogActivities(ctx);
  await catalog.refreshMediaCatalog({
    mediaId: series.id,
    operationId: op.id,
    cursor: null,
  });

  const seasonsAfter = await db.mediaItem.findMany({
    where: { kind: "season", parentId: series.id },
  });
  expect(seasonsAfter).toHaveLength(1);
  expect(seasonsAfter[0]?.id).toBe(scannedSeason.id);
  expect(seasonsAfter[0]?.tmdbId).toBe(901_001);

  const episodesAfter = await db.mediaItem.findMany({
    where: { kind: "episode", parentId: scannedSeason.id },
  });
  expect(episodesAfter).toHaveLength(1);
  expect(episodesAfter[0]?.id).toBe(scannedEpisode.id);
  expect(episodesAfter[0]?.tmdbId).toBe(901_101);
  expect(episodesAfter[0]?.title).toBe("Freedom Day");

  const coverage = await db.assetCoverage.findMany({
    where: { mediaId: scannedEpisode.id, current: true },
  });
  expect(coverage).toHaveLength(1);
});

test("a rescan keeps a folder's recorded show, gives new episodes the same one, and tolerates two files per episode", async () => {
  const db = cluster.database;
  const tvRoot = path.join(tempRoot, "recorded", "tv");
  const season = path.join(tvRoot, "The Diplomat", "Season 01");
  await mkdir(season, { recursive: true });
  const episode = (name: string) =>
    path.join(season, `The Diplomat - ${name}.mkv`);
  await Bun.write(episode("S01E01 - The Cinderella Thing"), "one");
  const options = {
    moviesRoot: path.join(tempRoot, "recorded", "movies"),
    tvRoot,
  };
  const first = await scanMediaLibrary(db, {
    ...options,
    resolveCatalog: () =>
      Promise.resolve({ tmdbId: 203_857, title: "The Diplomat", year: 2023 }),
  });
  expect(first).toMatchObject({ adoptedEpisodes: 1, errors: [] });

  await Bun.write(episode("S01E01 - The Cinderella Thing 2160p"), "copy");
  await Bun.write(episode("S01E02 - 5 to 9"), "two");
  const second = await scanMediaLibrary(db, {
    ...options,
    resolveCatalog: () =>
      Promise.resolve({ tmdbId: 93_020, title: "The Diplomat", year: 2019 }),
  });
  expect(second).toMatchObject({
    scannedFiles: 3,
    adoptedEpisodes: 2,
    updatedAssets: 0,
    skippedFiles: [],
    errors: [],
  });
  expect(
    await db.mediaItem.count({ where: { kind: "series", tmdbId: 93_020 } }),
  ).toBe(0);
  const show = await db.mediaItem.findUniqueOrThrow({
    where: { kind_tmdbId: { kind: "series", tmdbId: 203_857 } },
  });
  expect(
    await db.libraryAsset.count({ where: { editionRootId: show.id } }),
  ).toBe(3);
  const original = await db.libraryAsset.findUniqueOrThrow({
    where: { path: episode("S01E01 - The Cinderella Thing") },
    include: { coverage: true },
  });
  expect(original.coverage.map((row) => row.current)).toEqual([true]);
});
