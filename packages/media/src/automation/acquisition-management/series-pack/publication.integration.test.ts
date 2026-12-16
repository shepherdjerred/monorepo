import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import { assertAndInstallActualCaptions } from "#testing/series-workflow/per-episode/caption-acceptance.ts";
import {
  originalAllowance,
  providedAllowance,
  completeMemberBatches,
  assertWholePackPending,
} from "#testing/series-workflow/per-episode/publication-acceptance.ts";
import { createSeriesPackBoundedPublicationFileFacetV1 } from "#automation/files/series-pack/publication/facet.ts";
import { testPublicationExecution } from "#testing/publication-execution.ts";
import { FilePlanSchema } from "#automation/files/types.ts";
import { SeriesPackPublicationOutcomeV3Schema } from "#shared/acquisition/series-pack-publication-v1.ts";
import { sha256File } from "#filesystem/operations-io.ts";
import { workerFilePath } from "#automation/files/paths/locations.ts";
import { managedSeriesTestHarness } from "#automation/acquisition-management/test-support.ts";
import {
  assertTwoSeasonPlexPointers,
  readyPerEpisodePack,
} from "./test-support.ts";

const h = managedSeriesTestHarness();

test("twenty-four real episode files publish as one complete pack and install forty-eight requested captions under each original Activity allowance", async () => {
  const { upgrade } = h.videos();
  const { f, input } = await readyPerEpisodePack(h);
  await completeMemberBatches("staged", (batchIndex) =>
    originalAllowance(() =>
      f.physical.stageSeriesPackMembersV1({ ...input, batchIndex }),
    ),
  );
  expect(
    await originalAllowance(() => f.physical.sealSeriesPackStagingV1(input)),
  ).toEqual({ status: "staged" });
  const staged = await f.db.acquisitionAttempt.findUniqueOrThrow({
    where: { id: input.attemptId },
  });
  const plan = FilePlanSchema.parse(staged.filePlan);
  expect(plan).toHaveLength(24);
  expect(
    plan.every(
      (entry) =>
        entry.mediaIds.length === 1 && entry.embeddedSubtitles.length === 2,
    ),
  ).toBe(true);
  const facet = createSeriesPackBoundedPublicationFileFacetV1(f.files);
  await completeMemberBatches("prepared", (batchIndex) =>
    providedAllowance((budget) =>
      facet.prepareSeriesPackMembersPublicationV1(
        { ...input, batchIndex },
        testPublicationExecution(),
        budget,
      ),
    ),
  );
  expect(
    await providedAllowance((budget) =>
      facet.sealSeriesPackPublicationIntentV1(
        input,
        testPublicationExecution(),
        budget,
      ),
    ),
  ).toEqual({ status: "prepared" });
  await assertWholePackPending(f, input.attemptId);
  await completeMemberBatches("published", async (batchIndex) => {
    const result = await providedAllowance((budget) =>
      facet.publishSeriesPackMembersV1(
        { ...input, batchIndex },
        testPublicationExecution(),
        budget,
      ),
    );
    await assertWholePackPending(f, input.attemptId);
    return result;
  });
  expect(
    await providedAllowance((budget) =>
      facet.sealSeriesPackPublicationOutcomeV1(
        input,
        testPublicationExecution(),
        budget,
      ),
    ),
  ).toEqual({ status: "published" });
  const parent = await f.db.mediaPublicationTransition.findUniqueOrThrow({
    where: { attemptId: input.attemptId },
  });
  const outcome = SeriesPackPublicationOutcomeV3Schema.parse(parent.outcome);
  expect(outcome.entries).toHaveLength(24);
  expect(outcome.seriesPackPublication.publishReceipts).toHaveLength(6);
  expect(
    await originalAllowance(() => f.publication.publishMediaToPlex(input)),
  ).toEqual({ status: "available", reason: null });
  await assertAndInstallActualCaptions(f, input.attemptId);
  await f.publication.finalizeMediaAcquisition(input);
  const covered = await f.db.assetCoverage.findMany({
    where: { mediaId: { in: f.ids }, edition: "default", current: true },
    include: { asset: true },
  });
  expect(covered).toHaveLength(24);
  expect(new Set(covered.map((row) => row.assetId)).size).toBe(24);
  const checksum = createHash("sha256").update(upgrade).digest("hex");
  for (const row of covered) {
    expect(row.asset).toMatchObject({
      state: "published",
      checksum,
      sizeBytes: BigInt(upgrade.byteLength),
    });
    expect(await sha256File(workerFilePath(f.files, row.asset.path))).toBe(
      checksum,
    );
  }
  await assertTwoSeasonPlexPointers(f.db, f.ids, 24);
  expect(
    await f.db.acquisitionAttempt.findUniqueOrThrow({
      where: { id: input.attemptId },
    }),
  ).toMatchObject({ state: "completed", sponsorRequestId: null });
  expect(f.wire.additions()).toBe(1);
}, 60_000);
