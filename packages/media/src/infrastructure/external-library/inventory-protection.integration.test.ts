import { randomInt } from "node:crypto";
import { expect, test } from "vitest";
import { automationTestHarness } from "#testing/automation.ts";
import { requestTestMovieV4 } from "#testing/movie-v4.ts";
import { createMovieContinuationFixture } from "#testing/movie-workflow/retry-continuation-fixture.ts";
import { reconcileMovieIntentV4 } from "#automation/movie-editions/reconcile.ts";
import { reserveCandidate } from "#automation/acquisition-reservation.ts";
import { loadProfile } from "#automation/acquisition-candidates.ts";
import { externalLibraryProtected } from "./protection.ts";
import { EXTERNAL_INVENTORY_FRESHNESS_MS } from "./availability.ts";

const h = automationTestHarness();

async function unregistered(kind: "movie" | "episode", marker = "") {
  const db = h.database();
  const f = await h.fixture("100", { kind, chooseMovieEdition: false });
  const sectionId = kind === "movie" ? "1" : "2";
  const tmdbId = randomInt(1, 2_000_000_000);
  const media = await db.mediaItem.update({
    where: { id: f.media.id },
    data: {
      tmdbId,
      externalIds: { plexSectionId: sectionId, imdb: "tt1234567" },
    },
  });
  const scan = await db.reconciliationScan.create({
    data: {
      id: crypto.randomUUID(),
      kind: "inventory",
      progress: { section: 2, offset: 0 },
    },
  });
  const libraryPath = `Example ${media.id}/Example (2020)${marker}.mkv`;
  const observation = await db.plexInventoryObservation.create({
    data: {
      sectionId,
      kind,
      path: `/data/${kind === "movie" ? "movies" : "tv"}/${libraryPath}`,
      ratingKey: "100",
      guids: [{ id: `tmdb://${String(tmdbId)}` }],
      seasonNumber: media.seasonNumber,
      episodeNumber: media.episodeNumber,
      scanId: scan.id,
    },
  });
  const where = {
    sectionId_ratingKey_path: {
      sectionId,
      ratingKey: "100",
      path: observation.path,
    },
  };
  return { ...f, db, media, scan, observation, where, libraryPath };
}

test.each([
  { edition: "default", marker: "" },
  { edition: "extended_cut", marker: " {edition-Extended Cut}" },
] as const)(
  "an unregistered exact $edition movie stops discovery without being claimed",
  async ({ edition, marker }) => {
    const { db, media, user, where, observation } = await unregistered(
      "movie",
      marker,
    );
    const command = await requestTestMovieV4(db, user, media.id, edition);
    expect(
      await reconcileMovieIntentV4(h.context(), command.input),
    ).toMatchObject({
      status: "blocked",
      reason: "external_library_protected",
      attemptId: null,
    });
    expect(
      await externalLibraryProtected(
        db,
        [media.id],
        edition === "default" ? "extended_cut" : "default",
      ),
    ).toBe(false);
    expect(
      await db.plexInventoryObservation.findUniqueOrThrow({ where }),
    ).toEqual(observation);
    expect(await db.assetCoverage.count({ where: { mediaId: media.id } })).toBe(
      0,
    );
    expect(
      await db.acquisitionReservation.count({ where: { mediaId: media.id } }),
    ).toBe(0);
    expect(
      await db.libraryAsset.count({ where: { path: observation.path } }),
    ).toBe(0);
  },
);

test("a pack reservation sees a sibling in the fresh Plex scan even before registration", async () => {
  const f = await unregistered("episode");
  const { db, media, release, input } = f;
  const sibling = await db.mediaItem.create({
    data: {
      kind: "episode",
      title: "Sibling",
      parentId: media.parentId,
      seasonNumber: 1,
      episodeNumber: 2,
      tmdbId: randomInt(1, 2_000_000_000),
    },
  });
  await db.plexInventoryObservation.update({
    where: f.where,
    data: {
      episodeNumber: 2,
      guids: [{ id: `tmdb://${String(sibling.tmdbId)}` }],
    },
  });
  expect(await externalLibraryProtected(db, [media.id])).toBe(false);
  await db.releaseCandidate.update({
    where: { id: release.id },
    data: { mediaIds: [media.id, sibling.id] },
  });
  const profile = await loadProfile(db, media.id);
  if (profile === null) throw new Error("Fixture lost its profile");
  await expect(
    reserveCandidate(h.context(), input, {
      releaseId: release.id,
      profile,
      epoch: 0,
    }),
  ).rejects.toMatchObject({ code: "external_library_protected" });
  expect(await db.mediaIntent.count({ where: { mediaId: sibling.id } })).toBe(
    0,
  );
});

test("a coordinate or root GUID alone never identifies an episode", async () => {
  const { db, media, where } = await unregistered("episode");
  expect(await externalLibraryProtected(db, [media.id])).toBe(true);
  for (const data of [
    { episodeNumber: 2 },
    { episodeNumber: 1, seasonNumber: 2 },
    { seasonNumber: 1, guids: [{ id: "tvdb://1234" }] },
    { guids: [{ id: `tmdb://${String(media.tmdbId)}` }, { id: "tmdb://0" }] },
  ]) {
    await db.plexInventoryObservation.update({ where, data });
    expect(await externalLibraryProtected(db, [media.id])).toBe(false);
  }
});

test("an ambiguous label or conflicting catalog reference cannot establish an exact movie cut", async () => {
  const ambiguous = await unregistered("movie", " {edition-IMAX}");
  expect(
    await externalLibraryProtected(ambiguous.db, [ambiguous.media.id]),
  ).toBe(false);
  const { db, media, where } = await unregistered("movie");
  await db.plexInventoryObservation.update({
    where,
    data: {
      guids: [
        { id: `tmdb://${String(media.tmdbId)}` },
        { id: "imdb://tt9988776" },
      ],
    },
  });
  expect(await externalLibraryProtected(db, [media.id])).toBe(false);
});

test("only the latest fresh inventory with both libraries collected can veto acquisition", async () => {
  const { db, media, scan, where, observation } = await unregistered("movie");
  const check = () => externalLibraryProtected(db, [media.id]);
  expect(await check()).toBe(true);
  await db.plexInventoryObservation.update({
    where,
    data: {
      observedAt: new Date(Date.now() - EXTERNAL_INVENTORY_FRESHNESS_MS - 1000),
    },
  });
  expect(await check()).toBe(false);
  await db.plexInventoryObservation.update({
    where,
    data: { observedAt: observation.observedAt },
  });
  const newer = await db.reconciliationScan.create({
    data: {
      id: crypto.randomUUID(),
      kind: "inventory",
      progress: { section: 1 },
      startedAt: new Date(scan.startedAt.getTime() + 1),
    },
  });
  expect(await check()).toBe(true);
  await db.reconciliationScan.update({
    where: { id: newer.id },
    data: { progress: { section: 2 } },
  });
  expect(await check()).toBe(false);
});

test("current Media coverage stays eligible for an upgrade even when Plex observes it", async () => {
  const { db, media, observation } = await unregistered("movie");
  const owned = await db.libraryAsset.create({
    data: {
      path: observation.path,
      sizeBytes: 1234n,
      properties: {},
      owned: true,
      state: "published",
      coverage: { create: { mediaId: media.id, current: true } },
    },
  });
  expect(await externalLibraryProtected(db, [media.id])).toBe(false);
  expect(
    await db.libraryAsset.findUniqueOrThrow({ where: { id: owned.id } }),
  ).toEqual(owned);
});

test("a failed movie publication can restage its observed path without claiming any other file", async () => {
  const f = await createMovieContinuationFixture("default", {
    phase: "prepared",
  });
  try {
    const { db, input } = f;
    await f.settleOriginalFailure();
    const before = await f.evidence();
    if (before.plan === null) throw new Error("Expected a prepared movie plan");
    const media = await db.mediaItem.findUniqueOrThrow({
      where: { id: input.mediaId },
    });
    const scan = await db.reconciliationScan.create({
      data: {
        id: crypto.randomUUID(),
        kind: "inventory",
        progress: { section: 2 },
      },
    });
    const observation = {
      sectionId: "1",
      ratingKey: "400",
      kind: "movie",
      scanId: scan.id,
      guids: [{ id: `tmdb://${String(media.tmdbId)}` }],
      path: `/data/movies/${before.plan.entries[0].libraryPath}`,
    };
    await db.plexInventoryObservation.create({ data: observation });
    expect(await externalLibraryProtected(db, [media.id])).toBe(false);
    await db.plexInventoryObservation.create({
      data: {
        ...observation,
        path: observation.path.replace(".mkv", ".other.mkv"),
      },
    });
    expect(await externalLibraryProtected(db, [media.id])).toBe(true);
    expect(await f.evidence()).toEqual(before);
  } finally {
    await f.close();
  }
}, 60_000);

test("a rolled-back episode publication can restage the previously observed exact path", async () => {
  const { db, media, release, observation, input, libraryPath, where } =
    await unregistered("episode");
  const request = await db.mediaRequest.findFirstOrThrow({
    where: { mediaId: media.id },
  });
  const entries = [{ libraryPath, mediaIds: [media.id] }];
  const staged = await db.acquisitionAttempt.create({
    data: {
      operationId: input.operationId,
      sponsorRequestId: request.id,
      releaseId: release.id,
      state: "validating",
      generations: { [media.id]: input.generation },
      mediaIds: [media.id],
      filePlan: entries,
    },
  });
  await db.plexInventoryObservation.update({
    where,
    data: { observedAt: staged.createdAt },
  });
  const attempt = await db.acquisitionAttempt.update({
    where: { id: staged.id },
    data: { state: "obsolete" },
  });
  expect(await externalLibraryProtected(db, [media.id])).toBe(false);
  await db.plexInventoryObservation.create({
    data: {
      ...observation,
      guids: [{ id: `tmdb://${String(media.tmdbId)}` }],
      path: observation.path.replace(".mkv", ".other.mkv"),
    },
  });
  expect(await externalLibraryProtected(db, [media.id])).toBe(true);
  expect(
    await db.acquisitionAttempt.findUniqueOrThrow({
      where: { id: attempt.id },
    }),
  ).toEqual(attempt);
});
