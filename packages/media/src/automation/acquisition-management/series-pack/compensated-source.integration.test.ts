import path from "node:path";
import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import {
  stagedPerEpisodePublicationFixture,
  sealPerEpisodePublicationFixture,
  compensatePerEpisodePublicationFixture,
} from "#testing/series-workflow/per-episode/publication-fixture.ts";
import { providedAllowance } from "#testing/series-workflow/per-episode/publication-acceptance.ts";
import { perEpisodeSeedCommand } from "#testing/series-workflow/per-episode/seed-command.ts";
import { testPublicationExecution } from "#testing/publication-execution.ts";
import { sha256File } from "#filesystem/operations-io.ts";
import { workerFilePath } from "#automation/files/paths/locations.ts";
import { SeriesPackPublicationOutcomeV3Schema } from "#shared/acquisition/series-pack-publication-v1.ts";
import { managedSeriesTestHarness } from "#automation/acquisition-management/test-support.ts";
import {
  assertCurrentShowBindings,
  assertExhaustedBudgetBlocksSourceRemoval,
  assertSeedRemovableAndRemoved,
  assertTransitionImmutableAndRemovalIdempotent,
  revokeLastLeafAfterBatchZero,
  seedingWithBudget,
} from "./test-support.ts";

const h = managedSeriesTestHarness();

test("a real six-batch compensation seal permits obsolete source cleanup without changing any original library version or serving binding", async () => {
  const { original, upgrade } = h.videos();
  await h.context().refreshWriterLease();
  const f = await sealPerEpisodePublicationFixture(
    await stagedPerEpisodePublicationFixture(h.database(), h.trackDirectory, {
      original,
      upgrade,
    }),
  );
  await revokeLastLeafAfterBatchZero(f);
  expect(
    await providedAllowance((budget) =>
      f.facet.publishSeriesPackMembersV1(
        { ...f.input, batchIndex: 1 },
        testPublicationExecution(),
        budget,
      ),
    ),
  ).toEqual({ status: "obsolete", reason: "intent_obsolete" });
  const attempt = await f.f.db.acquisitionAttempt.findUniqueOrThrow({
    where: { id: f.input.attemptId },
  });
  if (attempt.torrentId === null)
    throw new Error("Actual owned transfer missing");
  const seed = await perEpisodeSeedCommand(
    f.f.db,
    attempt.torrentId,
    attempt.recoveryEpoch,
  );
  const seeding = seedingWithBudget(f.f.context);
  f.f.wire.control.allowSourceRemoval = true;
  expect(
    await providedAllowance((budget) =>
      seeding(budget).removeMediaTorrent(seed),
    ),
  ).toEqual({ status: "protected", reason: "source_in_use" });
  expect(f.f.wire.removals()).toBe(0);
  await compensatePerEpisodePublicationFixture(f);
  const immutable = await f.f.db.mediaPublicationTransition.findUniqueOrThrow({
    where: { attemptId: attempt.id },
  });
  const outcome = SeriesPackPublicationOutcomeV3Schema.parse(immutable.outcome);
  expect(outcome.kind).toBe("compensated");
  expect(outcome.seriesPackPublication.compensationReceipts).toHaveLength(6);
  expect(
    await f.f.db.acquisitionAttempt.findUniqueOrThrow({
      where: { id: attempt.id },
    }),
  ).toMatchObject({ state: "obsolete" });
  f.f.wire.control.ratio = 1;
  await assertExhaustedBudgetBlocksSourceRemoval(seeding, seed, f.f.wire);
  await assertSeedRemovableAndRemoved(
    seeding,
    seed,
    f.f.wire,
    path.join(f.f.files.roots.tv.downloads, "media", attempt.id),
  );
  expect(
    await f.f.db.libraryAsset.count({ where: { torrentId: seed.torrentId } }),
  ).toBe(0);
  const originals = await f.f.db.libraryAsset.findMany({
    where: { id: { in: f.f.originalAssetIds } },
  });
  expect(originals).toHaveLength(24);
  const checksum = createHash("sha256").update(original).digest("hex");
  for (const asset of originals) {
    expect(asset).toMatchObject({
      state: "published",
      version: 0,
      checksum,
      torrentId: null,
    });
    expect(await sha256File(workerFilePath(f.f.files, asset.path))).toBe(
      checksum,
    );
  }
  await assertCurrentShowBindings(
    f.f.db,
    f.plan,
    (entry) => entry.previousAssetId,
  );
  await assertTransitionImmutableAndRemovalIdempotent({
    db: f.f.db,
    attemptId: attempt.id,
    immutable,
    seeding,
    seed,
    wire: f.f.wire,
  });
}, 60_000);
