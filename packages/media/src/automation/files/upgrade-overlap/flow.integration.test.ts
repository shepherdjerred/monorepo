import path from "node:path";
import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { expect, test } from "vitest";
import { createPlexRuntimeFacets } from "#automation/network/plex-facets.ts";
import { FilePlanSchema } from "#automation/files/types.ts";
import { storedFilePath } from "#automation/files/paths/locations.ts";
import type { PlexClient, PlexItem } from "#integrations/plex.ts";
import { compileQualityGuide } from "#domain/quality-guide/compile.ts";
import guides from "#domain/quality-guide/guide-fixture.json";
import type { Database } from "#infrastructure/database.ts";
import { PrismaMediaApplication } from "#infrastructure/media-service.ts";
import { reconcileRetiredQualityProfiles } from "#infrastructure/quality-profiles/reconcile.ts";
import { automationTestHarness } from "#testing/automation.ts";
import { movieVideoFixture } from "#testing/movie-video.ts";
import { testPlexBindingExecution } from "#testing/plex-binding-execution.ts";
import { createManagedSeriesFixture } from "#testing/series-workflow/fixture.ts";
import { createManagedMovieFixture } from "#testing/movie-workflow/managed-fixture.ts";
import { acquireMovieFixture } from "#testing/movie-workflow/upgrade-fixture.ts";
import { createMediaFileActivities } from "#automation/files/activities.ts";
import { MovieFilePlanSchema } from "#shared/movie-editions/management/contracts.ts";
import { testPublicationExecution } from "#testing/publication-execution.ts";
import { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";

const h = automationTestHarness();
type BeforeSweep = NonNullable<
  Parameters<typeof createManagedSeriesFixture>[2]["beforeSweep"]
>;
type Part = NonNullable<PlexItem["Media"]>[number]["Part"][number];

function enableOverlapFixtureProfile(db: Database): BeforeSweep {
  return async (fixture) => {
    const { name, rules } = compileQualityGuide("series", {
      revision: guides.revision,
      committedAt: guides.committedAt,
      ...guides.sources.series,
    });
    const profile = await db.qualityProfile.create({
      data: { name, rules, versions: { create: { version: 0, rules } } },
    });
    const app = new PrismaMediaApplication(db, {
      keepDays: 30,
      serverMachineId: "fixture-server",
    });
    // The shared handoff fixture seeds an unrelated movie with the TV profile.
    await db.mediaIntent.updateMany({
      where: { mediaId: fixture.media.id, profileId: fixture.profile.id },
      data: { profileId: null },
    });
    await app.retireProfile(
      fixture.network.actor,
      crypto.randomUUID(),
      fixture.profile.id,
      {
        expectedVersion: fixture.profile.version,
        replacementId: profile.id,
        kind: "series",
      },
    );
    await reconcileRetiredQualityProfiles(db);
  };
}

function controlParts(plex: PlexClient, item: PlexItem) {
  const readPage = plex.libraryPage.bind(plex);
  const readMetadata = plex.metadata.bind(plex);
  let parts = item.Media;
  const render = (row: PlexItem): PlexItem =>
    row.ratingKey === item.ratingKey ? { ...row, Media: parts ?? [] } : row;
  plex.libraryPage = async (input, signal) => {
    const page = await readPage(input, signal);
    return { ...page, items: page.items.map((row) => render(row)) };
  };
  plex.metadata = async (key, signal) =>
    render(await readMetadata(key, signal));
  return (...visible: Part[]) => {
    parts = visible.map((part) => ({ Part: [part] }));
  };
}

function digest(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

test("ordinary TV upgrade keeps a playable copy through real overlap proof, canonical proof and alias retirement", async () => {
  const original = await movieVideoFixture(1280);
  const upgrade = await movieVideoFixture(1920, undefined, {
    bitrateKbps: 160_000,
  });
  let directory: string | undefined;
  try {
    const f = await createManagedSeriesFixture(
      h.database(),
      (created) => {
        directory = created;
      },
      {
        original,
        upgrade,
        episodeCount: 1,
        canonicalStorage: true,
        beforeSweep: enableOverlapFixtureProfile(h.database()),
      },
    );
    const command = await f.reserve();
    const verification = { ...command, kind: "ordinary" } as const;
    const batch = { ...verification, batchIndex: 0 };
    const plex = createPlexRuntimeFacets(f.context, () =>
      Promise.resolve(false),
    ).plexBinding;
    const verify = (phase?: "canonical") =>
      plex.verifyMediaUpgradeInPlexV1(
        { ...verification, ...(phase === undefined ? {} : { phase }) },
        testPlexBindingExecution(),
      );
    const originalChecksum = digest(original);
    const upgradeChecksum = digest(upgrade);
    const originalItem = f.plexItems[0];
    const predecessor = originalItem?.Media?.[0]?.Part[0];
    if (originalItem === undefined || predecessor?.id === undefined)
      throw new Error("Fixture predecessor lacks an exact Plex Part");
    const showParts = controlParts(f.context.plex, originalItem);
    expect(await f.acquired.submitMediaTorrent(command)).toEqual({
      status: "submitted",
      reason: null,
    });
    expect(await f.acquired.observeMediaAcquisition(command)).toEqual({
      status: "ready",
      reason: null,
    });
    const stageInput = {
      ...command,
      verifyUpgradeBeforeReplaceV1: true,
    } as const;
    const inspection = await f.physical.inspectAndStageMedia({
      ...stageInput,
      stagingBatch: { schemaVersion: 1, batchIndex: null },
    });
    if (inspection.status !== "staging")
      throw new Error(
        `Fixture did not produce a staged plan cursor: ${JSON.stringify(inspection)}`,
      );
    expect(
      await f.physical.inspectAndStageMedia({
        ...stageInput,
        stagingBatch: {
          schemaVersion: 1,
          batchIndex: inspection.nextBatchIndex,
          filePlanHash: inspection.filePlanHash,
        },
      }),
    ).toEqual({ status: "staged", upgradeOverlap: true });

    const attempt = await f.db.acquisitionAttempt.findUniqueOrThrow({
      where: { id: command.attemptId },
    });
    const entry = FilePlanSchema.parse(attempt.filePlan)[0];
    if (entry?.upgradeOverlap === undefined)
      throw new Error("Fixture lost its overlap plan");
    const originalPath = path.join(f.files.roots.tv.library, entry.libraryPath);
    const alias = path.join(
      f.files.roots.tv.library,
      entry.upgradeOverlap.aliasLibraryPath,
    );
    const aliasPart = {
      id: predecessor.id + 100,
      size: upgrade.byteLength,
      file: storedFilePath(
        f.files,
        "tv",
        "library",
        entry.upgradeOverlap.aliasLibraryPath,
      ),
    };
    const canonicalPart = {
      ...aliasPart,
      id: predecessor.id + 200,
      file: predecessor.file,
    };
    expect(originalPath).toBe(f.target);
    expect(await f.physical.exposeMediaUpgradeV1(batch)).toEqual({
      status: "exposed",
      nextBatchIndex: null,
    });
    expect(digest(await readFile(alias))).toBe(upgradeChecksum);
    expect(await verify()).toEqual({
      status: "waiting",
      reason: "upgrade_candidate_not_seen",
    });
    expect(await f.physical.promoteMediaFiles(command)).toEqual({
      status: "blocked",
      reason: "upgrade_overlap_verification_required",
    });
    expect(digest(await readFile(originalPath))).toBe(originalChecksum);

    showParts(predecessor, aliasPart);
    expect(await verify()).toEqual({ status: "verified" });
    expect(await f.physical.abortMediaUpgradeV1(batch)).toEqual({
      status: "protected",
      reason: "upgrade_exposure_verified",
    });
    expect(digest(await readFile(originalPath))).toBe(originalChecksum);
    expect(await f.physical.promoteMediaFiles(command)).toEqual({
      status: "published",
    });
    expect(await f.acquired.observeMediaAcquisition(command)).toEqual({
      status: "ready",
      reason: "resume_committed_publication",
      upgradeOverlap: true,
    });
    expect(digest(await readFile(originalPath))).toBe(upgradeChecksum);
    expect(digest(await readFile(alias))).toBe(upgradeChecksum);

    showParts(aliasPart);
    expect(await verify("canonical")).toEqual({
      status: "waiting",
      reason: "upgrade_canonical_not_seen",
    });
    expect(await f.physical.retireMediaUpgradeAliasV1(batch)).toEqual({
      status: "protected",
      reason: "upgrade_canonical_verification_required",
    });
    expect(digest(await readFile(alias))).toBe(upgradeChecksum);
    showParts(canonicalPart, aliasPart);
    expect(await verify("canonical")).toEqual({ status: "verified" });
    expect(digest(await readFile(alias))).toBe(upgradeChecksum);
    expect(await f.physical.retireMediaUpgradeAliasV1(batch)).toEqual({
      status: "retired",
      nextBatchIndex: null,
    });
    expect(await f.physical.retireMediaUpgradeAliasV1(batch)).toEqual({
      status: "retired",
      nextBatchIndex: null,
    });
    await expect(readFile(alias)).rejects.toMatchObject({ code: "ENOENT" });
    expect(digest(await readFile(originalPath))).toBe(upgradeChecksum);

    showParts(canonicalPart);
    expect(
      await plex.publishMediaToPlex(command, testPlexBindingExecution()),
    ).toEqual({ status: "available", reason: null });
    await f.publication.finalizeMediaAcquisition(command);
    expect(
      await f.db.acquisitionAttempt.findUniqueOrThrow({
        where: { id: command.attemptId },
      }),
    ).toMatchObject({ state: "completed" });
  } finally {
    if (directory !== undefined)
      await rm(directory, { recursive: true, force: true });
  }
});

test("a named movie upgrade keeps the cut and the exact old file until Plex verifies the replacement", async () => {
  const original = await movieVideoFixture();
  const upgrade = await movieVideoFixture(3840, undefined, {
    bitrateKbps: 160_000,
  });
  let directory: string | undefined;
  try {
    const db = h.database();
    const f = await createManagedMovieFixture(
      h,
      "extended_cut",
      (created) => {
        directory = created;
      },
      {
        original,
        upgrade,
        beforeQueue: async (fixture) => {
          const { name, rules } = compileQualityGuide("movie", {
            revision: guides.revision,
            committedAt: guides.committedAt,
            ...guides.sources.movie,
          });
          const replacement = await db.qualityProfile.create({
            data: { name, rules, versions: { create: { version: 0, rules } } },
          });
          const app = new PrismaMediaApplication(db, {
            keepDays: 30,
            serverMachineId: "fixture-server",
          });
          await app.retireProfile(
            fixture.network.actor,
            crypto.randomUUID(),
            fixture.profile.id,
            {
              expectedVersion: fixture.profile.version,
              replacementId: replacement.id,
              kind: "movie",
            },
          );
          await reconcileRetiredQualityProfiles(db);
        },
      },
    );
    const command = await acquireMovieFixture(f);
    const verification = { ...command, kind: "movie" } as const;
    const batch = { ...verification, batchIndex: 0 } as const;
    const files = createMediaFileActivities(f.files);
    const plex = createPlexRuntimeFacets(f.context, () =>
      Promise.resolve(false),
    ).plexBinding;
    const verify = (phase?: "canonical") =>
      plex.verifyMediaUpgradeInPlexV1(
        { ...verification, ...(phase === undefined ? {} : { phase }) },
        testPlexBindingExecution(),
      );
    const item = f.item();
    const previous = item.Media?.[0]?.Part[0];
    if (previous?.id === undefined)
      throw new Error("Named movie fixture lacks a previous Part");
    const showParts = controlParts(f.context.plex, item);
    expect(
      await f.fileMovie.inspectAndStageMovieV4(
        { ...command, verifyUpgradeBeforeReplaceV1: true },
        testPublicationExecution(),
      ),
    ).toEqual({ status: "staged", upgradeOverlap: true });
    const attempt = await db.acquisitionAttempt.findUniqueOrThrow({
      where: { id: command.attemptId },
    });
    const entry = MovieFilePlanSchema.parse(attempt.filePlan).entries[0];
    if (entry.upgradeOverlap === undefined)
      throw new Error("Named movie fixture lost overlap plan");
    expect(entry.upgradeOverlap.aliasLibraryPath).toContain(
      "{edition-Extended Cut}",
    );
    const target = path.join(f.files.roots.movies.library, entry.libraryPath);
    const alias = {
      id: previous.id + 100,
      size: upgrade.byteLength,
      file: storedFilePath(
        f.files,
        "movies",
        "library",
        entry.upgradeOverlap.aliasLibraryPath,
      ),
    };
    expect(await files.exposeMediaUpgradeV1(batch)).toEqual({
      status: "exposed",
      nextBatchIndex: null,
    });
    expect(await verify()).toEqual({
      status: "waiting",
      reason: "upgrade_candidate_not_seen",
    });
    expect(digest(await readFile(target))).toBe(digest(original));
    showParts(previous, alias);
    expect(await verify()).toEqual({ status: "verified" });
    expect(
      await f.fileMovie.prepareMoviePublicationV4(
        command,
        testPublicationExecution(),
        new PublicationAuthorityReadBudget(),
      ),
    ).toEqual({ status: "prepared" });
    expect(
      await f.fileMovie.promoteMovieFilesV4(
        command,
        testPublicationExecution(),
      ),
    ).toEqual({ status: "published" });
    expect(digest(await readFile(target))).toBe(digest(upgrade));
    const canonical = { ...alias, id: previous.id + 200, file: previous.file };
    showParts(canonical, alias);
    expect(await verify("canonical")).toEqual({ status: "verified" });
    expect(await files.retireMediaUpgradeAliasV1(batch)).toEqual({
      status: "retired",
      nextBatchIndex: null,
    });
    await expect(
      readFile(
        path.join(
          f.files.roots.movies.library,
          entry.upgradeOverlap.aliasLibraryPath,
        ),
      ),
    ).rejects.toMatchObject({ code: "ENOENT" });
    showParts(canonical);
    expect(
      await f.movie.publishMovieToPlexV4(command, testPlexBindingExecution()),
    ).toEqual({ status: "available", reason: null });
    await f.movie.finalizeMovieAcquisitionV4(
      command,
      testPlexBindingExecution(),
    );
    expect(
      await db.acquisitionAttempt.findUniqueOrThrow({
        where: { id: command.attemptId },
      }),
    ).toMatchObject({ state: "completed" });
  } finally {
    if (directory !== undefined)
      await rm(directory, { recursive: true, force: true });
  }
});
