import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import type { CollectedLibraryDiskFile } from "#shared/library-scan/contract.ts";
import { startMediaTestPostgres } from "#testing/postgres.ts";
import { reconcileLibraryListing } from "./library-scan/run.ts";

let cluster: Awaited<ReturnType<typeof startMediaTestPostgres>>;
let root: string;
let tmdbId = 70_000;
beforeAll(async () => {
  cluster = await startMediaTestPostgres();
});
beforeEach(() => {
  root = `/library/${crypto.randomUUID()}`;
});
afterAll(() => cluster.close());

test("a deleted file ends its title without asking for it again", async () => {
  const kept = movie("Kept");
  const deleted = movie("Deleted");
  await scan([kept, deleted]);
  const deletedAsset = await cluster.database.libraryAsset.findUniqueOrThrow({
    where: { path: deleted.absolutePath },
  });
  const wedged = await cluster.database.operation.create({
    data: {
      kind: "acquire_subtitles",
      targetId: deletedAsset.id,
      status: "reconciling",
      payload: { assetId: deletedAsset.id, language: "en" },
      result: { reason: "subtitle_download_outcome_unknown" },
    },
  });

  const summary = await scan([kept]);

  expect(summary).toMatchObject({ removedFiles: 1, errors: [] });
  expect(await intent(deleted)).toMatchObject({
    availability: "removed",
    desiredPresence: false,
    monitoring: false,
    intentionallyRemovedAt: expect.any(Date),
  });
  const deletedItem = await cluster.database.mediaItem.findUniqueOrThrow({
    where: { id: await mediaId(deleted) },
  });
  const keptItem = await cluster.database.mediaItem.findUniqueOrThrow({
    where: { id: await mediaId(kept) },
  });
  expect(deletedItem.addedAt).toBeNull();
  expect(keptItem.addedAt).not.toBeNull();
  expect(await intent(kept)).toMatchObject({ availability: "available" });
  expect(
    await cluster.database.operation.findUniqueOrThrow({
      where: { id: wedged.id },
    }),
  ).toMatchObject({ status: "completed", result: { reason: "asset_missing" } });
  expect(await cluster.database.operation.count()).toBe(1);
  expect(await scan([kept])).toMatchObject({ removedFiles: 0 });
});

test("a file that comes back makes its title available again", async () => {
  const kept = movie("Kept");
  const returning = movie("Returning");
  await scan([kept, returning]);
  await scan([kept]);

  await scan([kept, returning]);

  expect(await intent(returning)).toMatchObject({
    availability: "available",
    desiredPresence: true,
    intentionallyRemovedAt: null,
  });
  expect(await currentPaths(returning)).toEqual([returning.absolutePath]);
  const returningItem = await cluster.database.mediaItem.findUniqueOrThrow({
    where: { id: await mediaId(returning) },
  });
  expect(returningItem.addedAt).not.toBeNull();
});

test("a replaced file hands its title to the new one", async () => {
  const kept = movie("Kept");
  const old = movie("Replaced");
  await scan([kept, old]);
  const replacement = {
    ...old,
    absolutePath: old.absolutePath.replace(".mkv", " 2160p.mkv"),
    relativePath: old.relativePath.replace(".mkv", " 2160p.mkv"),
  };

  expect(await scan([kept, replacement])).toMatchObject({ removedFiles: 1 });

  expect(await intent(old)).toMatchObject({ availability: "available" });
  expect(await currentPaths(old)).toEqual([replacement.absolutePath]);
});

test("an empty library folder changes nothing and is reported", async () => {
  const files = [movie("One"), movie("Two")];
  await scan(files);

  const summary = await scan([]);

  expect(summary.removedFiles).toBe(0);
  expect(summary.errors).toEqual([
    { relativePath: root, message: expect.stringContaining("2 of 2") },
  ]);
  for (const file of files)
    expect(await intent(file)).toMatchObject({ availability: "available" });
});

test("a library folder that lost too many files changes nothing", async () => {
  const files = Array.from({ length: 60 }, (_, index) =>
    movie(`Bulk ${String(index)}`),
  );
  await scan(files);
  expect(await scan(files.slice(26))).toMatchObject({
    removedFiles: 0,
    errors: [{ relativePath: root }],
  });
  expect(await scan(files.slice(25))).toMatchObject({
    removedFiles: 25,
    errors: [],
  });
});

test("files recorded after the listing began are left alone", async () => {
  const kept = movie("Kept");
  const late = movie("Late");
  await scan([kept, late]);
  const startedAt = new Date(Date.now() - 60_000);
  expect(await scan([kept], startedAt)).toMatchObject({ removedFiles: 0 });
});

test("an acquisition in progress keeps its title out of the check", async () => {
  const kept = movie("Kept");
  const busy = movie("Busy");
  await scan([kept, busy]);
  await reserve(await mediaId(busy));
  expect(await scan([kept])).toMatchObject({ removedFiles: 0, errors: [] });
});

test("a wanted title whose file another app delivered becomes available", async () => {
  const delivered = movie("Delivered");
  const item = await cluster.database.mediaItem.create({
    data: { kind: "movie", title: "Delivered", tmdbId: tmdbOf(delivered) },
  });
  await cluster.database.mediaIntent.create({
    data: {
      mediaId: item.id,
      editionRootId: item.id,
      desiredPresence: true,
      monitoring: true,
      generation: 1,
    },
  });

  await scan([delivered]);

  expect(await intent(delivered)).toMatchObject({
    availability: "available",
    generation: 2,
  });
});

test("a known file keeps its episode after TMDB renumbers it", async () => {
  const id = ++tmdbId;
  const relativePath = `Renumbered {tmdb-${String(id)}}/Season 01/Renumbered - S01E02.mkv`;
  const file: CollectedLibraryDiskFile = {
    kind: "tv",
    relativePath,
    absolutePath: `${root}/${relativePath}`,
    facts: { sizeBytes: "10", mtimeMs: 1 },
  };
  await scan([file]);
  const episode = await cluster.database.mediaItem.findFirstOrThrow({
    where: { kind: "episode", parent: { parent: { tmdbId: id } } },
  });
  await cluster.database.mediaItem.update({
    where: { id: episode.id },
    data: { episodeNumber: 1 },
  });

  await scan([file]);

  const rows = await cluster.database.assetCoverage.findMany({
    where: { asset: { path: file.absolutePath } },
  });
  expect(rows.map((row) => row.mediaId)).toEqual([episode.id]);
});

function movie(title: string): CollectedLibraryDiskFile {
  const relativePath = `${title} (2020) {tmdb-${String(++tmdbId)}}/${title}.mkv`;
  return {
    kind: "movie",
    relativePath,
    absolutePath: `${root}/${relativePath}`,
    facts: { sizeBytes: "10", mtimeMs: 1 },
  };
}

function scan(
  files: readonly CollectedLibraryDiskFile[],
  startedAt = new Date(Date.now() + 1000),
) {
  return reconcileLibraryListing(cluster.database, {
    files,
    startedAt,
    roots: [root],
  });
}

function tmdbOf(file: CollectedLibraryDiskFile): number {
  return Number(/tmdb-(\d+)/u.exec(file.relativePath)?.[1]);
}

async function mediaId(file: CollectedLibraryDiskFile) {
  const item = await cluster.database.mediaItem.findUniqueOrThrow({
    where: { kind_tmdbId: { kind: "movie", tmdbId: tmdbOf(file) } },
  });
  return item.id;
}

async function intent(file: CollectedLibraryDiskFile) {
  return cluster.database.mediaIntent.findUniqueOrThrow({
    where: {
      mediaId_edition: { mediaId: await mediaId(file), edition: "default" },
    },
  });
}

async function currentPaths(file: CollectedLibraryDiskFile) {
  const rows = await cluster.database.assetCoverage.findMany({
    where: { mediaId: await mediaId(file), current: true },
    include: { asset: true },
  });
  return rows.map((row) => row.asset.path);
}

async function reserve(id: string) {
  const db = cluster.database;
  const release = await db.releaseCandidate.create({
    data: {
      providerId: "knaben",
      providerReleaseId: crypto.randomUUID(),
      title: "Fixture",
      attributes: {},
      evaluation: {},
    },
  });
  await db.acquisitionAttempt.create({
    data: {
      operationId: crypto.randomUUID(),
      releaseId: release.id,
      mediaIds: [id],
      generations: { [id]: 0 },
      state: "downloading",
      reservations: { create: { mediaId: id, generation: 0 } },
    },
  });
}
