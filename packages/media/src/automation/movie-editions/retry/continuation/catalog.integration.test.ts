import { expect, test } from "vitest";
import { z } from "zod";
import { createSweepActivities } from "#automation/sweeps.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import { readMovieAssessment } from "#infrastructure/movie-editions/release-assessment.ts";
import {
  finishMovieFixturePublication,
  publishMovieFixtureFiles,
} from "#testing/movie-workflow/upgrade-fixture.ts";
import { testPlexBindingExecution } from "#testing/plex-binding-execution.ts";
import { testPublicationExecution } from "#testing/publication-execution.ts";
import {
  attemptInput,
  continuationHarness,
  literalBirth,
  type Fixture,
} from "./support.ts";

const h = continuationHarness();

async function refreshCatalog(f: Fixture, alias = "A localized title") {
  const media = await f.db.mediaItem.findUniqueOrThrow({
    where: { id: f.input.mediaId },
  });
  const catalog = {
    schemaVersion: 1,
    references: [
      { kind: "movie", namespace: "tmdb", value: String(media.tmdbId) },
    ],
    originalTitle: null,
    aliases: [{ title: alias, country: "GB", type: "", source: "tmdb" }],
  };
  await f.db.mediaItem.update({
    where: { id: media.id },
    data: {
      externalIds: {
        ...z.record(z.string(), z.json()).parse(media.externalIds),
        catalogIdentity: { ...catalog, evidenceDigest: identityHash(catalog) },
      },
      version: { increment: 1 },
    },
  });
}

test.each(["default", "extended_cut"] as const)(
  "%s prepared upgrade automatically revalidates an alias refresh and reuses the original download and plan",
  async (edition) => {
    const f = await h.fixture(edition, "prepared", { upgrade: true });
    const before = await f.evidence();
    if (before.attempt === null || before.plan === null)
      throw new Error("Expected a retained movie upgrade");
    const originalFiles = await f.fileEvidence();
    const releaseId = before.attempt.releaseId;
    const prior = await f.db.movieReleaseAssessment.findFirstOrThrow({
      where: { releaseId },
    });
    await refreshCatalog(f);
    const queued = await f.retry(true);
    const repeated = await f.retry(true);
    expect(repeated.operation.id).toBe(queued.operation.id);
    const assessments = await f.db.movieReleaseAssessment.findMany({
      where: { releaseId },
    });
    expect(assessments).toHaveLength(2);
    expect(assessments).toContainEqual(prior);
    const current = assessments.find((row) => row.id !== prior.id);
    if (current === undefined) throw new Error("Catalog refresh was lost");
    expect(current.canonicalHash).not.toBe(prior.canonicalHash);
    expect(readMovieAssessment(current).value.attributes).toEqual(
      readMovieAssessment(prior).value.attributes,
    );
    expect(
      await f.movie.reconcileMovieIntentV4(
        queued.input,
        testPlexBindingExecution(),
      ),
    ).toMatchObject({ status: "acquire", attemptId: before.attempt.id });
    expect(await f.fileEvidence()).toEqual(originalFiles);
    const input = await attemptInput(f, queued.input.operationId);
    expect(
      await f.movie.submitMovieTorrentV4(input, testPlexBindingExecution()),
    ).toMatchObject({ status: "submitted" });
    expect(
      await f.movie.observeMovieAcquisitionV4(
        input,
        testPlexBindingExecution(),
      ),
    ).toMatchObject({ status: "ready" });
    await publishMovieFixtureFiles(f, input);
    await finishMovieFixturePublication(f, input);
    const completed = await f.evidence();
    if (completed.attempt === null)
      throw new Error("Expected a completed upgrade");
    expect(literalBirth(completed.attempt)).toEqual(
      literalBirth(before.attempt),
    );
    expect(completed.attempt.state).toBe("completed");
    expect(completed.attempt.filePlan).toEqual(before.attempt.filePlan);
    expect(completed.attempt.torrentId).toBe(before.attempt.torrentId);
    expect(completed.torrentCount).toBe(before.torrentCount);
    expect(completed.adds).toBe(before.adds);
    await f.finishMediaOperation({
      operationId: input.operationId,
      status: "completed",
      reason: null,
    });
    const acknowledgement = await f.retry();
    expect(
      await f.movie.reconcileMovieIntentV4(
        acknowledgement.input,
        testPlexBindingExecution(),
      ),
    ).toMatchObject({ status: "available", attemptId: null });
    expect(await f.evidence()).toEqual(completed);
    expect(
      await f.db.movieReleaseAssessment.count({ where: { releaseId } }),
    ).toBe(2);
  },
  60_000,
);

test.each([
  { year: 2001 },
  { title: "Another movie" },
  { tmdbId: 999_222 },
  { runtimeMinutes: 181 },
  { originalLanguage: "ru" },
])(
  "a changed movie or policy (%j) cannot reuse a prepared download",
  async (data) => {
    const f = await h.fixture("default", "prepared");
    await f.db.mediaItem.update({
      where: { id: f.input.mediaId },
      data: { ...data, version: { increment: 1 } },
    });
    await refreshCatalog(f, "Workflow Fixture");
    const before = await f.evidence();
    const journals = await f.journalEvidence();
    await createSweepActivities(f.context).sweepMediaWork({
      kind: "downloads",
      cursor: null,
      sweepId: crypto.randomUUID(),
    });
    expect(
      await f.db.operation.count({
        where: {
          targetId: f.input.mediaId,
          status: "queued",
          kind: "reconcile_movie_edition_v4",
        },
      }),
    ).toBe(0);
    expect(await f.db.movieReleaseAssessment.count()).toBe(1);
    expect(await f.evidence()).toEqual(before);
    expect(await f.journalEvidence()).toEqual(journals);
  },
  60_000,
);

test("a second catalog change after admission is rechecked before promotion", async () => {
  const f = await h.fixture("default", "prepared");
  const queued = await f.retry(true);
  await refreshCatalog(f);
  expect(
    await f.movie.reconcileMovieIntentV4(
      queued.input,
      testPlexBindingExecution(),
    ),
  ).toMatchObject({ status: "acquire" });
  expect(await f.db.movieReleaseAssessment.count()).toBe(2);
  const journals = await f.journalEvidence();
  await refreshCatalog(f, "Another localized title");
  expect(
    await f.fileMovie.promoteMovieFilesV4(
      await attemptInput(f, queued.input.operationId),
      testPublicationExecution(),
    ),
  ).toMatchObject({ status: "blocked", reason: "identity_mapping_changed" });
  expect(await f.journalEvidence()).toEqual(journals);
  expect(await f.fileEvidence()).toEqual([]);
}, 60_000);
