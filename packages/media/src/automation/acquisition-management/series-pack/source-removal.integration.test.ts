import path from "node:path";
import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { expect, test } from "vitest";
import { z } from "zod";
import {
  stagedPerEpisodePublicationFixture,
  commitPerEpisodePublicationFixture,
} from "#testing/series-workflow/per-episode/publication-fixture.ts";
import {
  originalAllowance,
  providedAllowance,
} from "#testing/series-workflow/per-episode/publication-acceptance.ts";
import { sha256File } from "#filesystem/operations-io.ts";
import { workerFilePath } from "#automation/files/paths/locations.ts";
import { managedSeriesTestHarness } from "#automation/acquisition-management/test-support.ts";
import {
  assertCurrentShowBindings,
  assertExhaustedBudgetBlocksSourceRemoval,
  assertFailedPlexTriggersRollback,
  assertSeedRemovableAndRemoved,
  assertTransitionImmutableAndRemovalIdempotent,
  seedingWithBudget,
} from "./test-support.ts";

const h = managedSeriesTestHarness();

test("a real twenty-four-file failed-Plex rollback retains both playable seasons while removing only its isolated owned source under the original hundred-row allowance", async () => {
  const { original, upgrade } = h.videos();
  await h.context().refreshWriterLease();
  const f = await commitPerEpisodePublicationFixture(
    await stagedPerEpisodePublicationFixture(h.database(), h.trackDirectory, {
      original,
      upgrade,
    }),
  );
  const immutable = await f.f.db.mediaPublicationTransition.findUniqueOrThrow({
    where: { attemptId: f.input.attemptId },
  });
  f.f.wire.control.allowSourceRemoval = true;
  await assertFailedPlexTriggersRollback(f);
  const attempt = await f.f.db.acquisitionAttempt.findUniqueOrThrow({
    where: { id: f.input.attemptId },
  });
  const torrentId = attempt.torrentId;
  if (torrentId === null)
    throw new Error("Actual source-owning rollback lost its transfer");
  const seedOperation = await f.f.db.operation.findUniqueOrThrow({
    where: { idempotencyKey: `seed:${torrentId}` },
  });
  const seedEnvelope = z
    .strictObject({
      kind: z.literal("maintain_torrent"),
      recoveryEpoch: z.int().nonnegative(),
      operationId: z.uuid(),
      torrentId: z.uuid(),
    })
    .parse(seedOperation.payload);
  const seedInput = {
    operationId: seedEnvelope.operationId,
    torrentId: seedEnvelope.torrentId,
  };
  expect(seedOperation).toMatchObject({
    kind: "maintain_torrent",
    targetId: torrentId,
  });
  expect(seedInput).toEqual({ operationId: seedOperation.id, torrentId });
  expect(seedEnvelope.recoveryEpoch).toBe(attempt.recoveryEpoch);
  const seeding = seedingWithBudget(f.f.context);
  // A database rollback is insufficient until the actual Network rebind has settled.
  expect(
    await providedAllowance((budget) =>
      seeding(budget).removeMediaTorrent(seedInput),
    ),
  ).toEqual({ status: "protected", reason: "source_dependencies_changed" });
  expect(f.f.wire.removals()).toBe(0);
  expect(
    await originalAllowance(() =>
      f.f.publication.publishRolledBackMedia(f.input),
    ),
  ).toEqual({ status: "available", reason: null });
  await assertExhaustedBudgetBlocksSourceRemoval(seeding, seedInput, f.f.wire);
  const isolated = path.join(f.f.files.roots.tv.downloads, "media", attempt.id);
  const sourceDirectory = await lstat(isolated);
  expect(sourceDirectory.isDirectory()).toBe(true);
  expect(
    await providedAllowance((budget) =>
      seeding(budget).evaluateMediaSeeding(seedInput),
    ),
  ).toEqual({ status: "seeding", reason: "seeding_required" });
  expect(f.f.wire.removals()).toBe(0);
  // Only the external qBit wire advances a real observation. Original receipt,
  // policy, SQL/SDK clocks and the actual evaluator remain unchanged.
  f.f.wire.control.ratio = 1;
  await assertSeedRemovableAndRemoved(seeding, seedInput, f.f.wire, isolated);
  const restored = await f.f.db.libraryAsset.findMany({
    where: { id: { in: f.f.originalAssetIds } },
  });
  const expected = createHash("sha256").update(original).digest("hex");
  expect(restored).toHaveLength(24);
  for (const asset of restored) {
    expect(asset).toMatchObject({
      checksum: expected,
      state: "published",
      version: 2,
      torrentId: null,
    });
    expect(await sha256File(workerFilePath(f.f.files, asset.path))).toBe(
      expected,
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
    seed: seedInput,
    wire: f.f.wire,
  });
}, 60_000);
