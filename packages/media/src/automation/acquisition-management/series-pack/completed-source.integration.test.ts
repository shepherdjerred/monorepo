import path from "node:path";
import { expect, test } from "vitest";
import {
  stagedPerEpisodePublicationFixture,
  commitPerEpisodePublicationFixture,
} from "#testing/series-workflow/per-episode/publication-fixture.ts";
import {
  providedAllowance,
  originalAllowance,
} from "#testing/series-workflow/per-episode/publication-acceptance.ts";
import { assertAndInstallActualCaptions } from "#testing/series-workflow/per-episode/caption-acceptance.ts";
import { perEpisodeSeedCommand } from "#testing/series-workflow/per-episode/seed-command.ts";
import { testPlexBindingExecution } from "#testing/plex-binding-execution.ts";
import { createSeedingActivities } from "#automation/seeding.ts";
import { createOutboxActivities } from "#automation/store.ts";
import { sha256File } from "#filesystem/operations-io.ts";
import { workerFilePath } from "#automation/files/paths/locations.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import { managedSeriesTestHarness } from "#automation/acquisition-management/test-support.ts";
import {
  assertCurrentShowBindings,
  assertExhaustedBudgetBlocksSourceRemoval,
  assertSeedRemovableAndRemoved,
  assertTransitionImmutableAndRemovalIdempotent,
  seedingWithBudget,
} from "./test-support.ts";

const h = managedSeriesTestHarness();

test("a genuine completed twenty-four-file publication protects pending household captions, then removes only its owned source after actual caption installation and policy satisfaction", async () => {
  await h.context().refreshWriterLease();
  const f = await commitPerEpisodePublicationFixture(
    await stagedPerEpisodePublicationFixture(
      h.database(),
      h.trackDirectory,
      h.videos(),
    ),
  );
  expect(
    await originalAllowance(() => f.f.publication.publishMediaToPlex(f.input)),
  ).toEqual({ status: "available", reason: null });
  await f.f.publication.finalizeMediaAcquisition(f.input);
  const attempt = await f.f.db.acquisitionAttempt.findUniqueOrThrow({
    where: { id: f.input.attemptId },
  });
  expect(attempt.state).toBe("completed");
  if (attempt.torrentId === null)
    throw new Error("Actual completed source-owning attempt lost its transfer");
  const seed = await perEpisodeSeedCommand(
    f.f.db,
    attempt.torrentId,
    attempt.recoveryEpoch,
  );
  const immutable = await f.f.db.mediaPublicationTransition.findUniqueOrThrow({
    where: { attemptId: attempt.id },
  });
  const assets = f.plan.map((entry) => entry.assetId);
  const pending = await f.f.db.operation.findMany({
    where: {
      kind: "acquire_subtitles",
      targetId: { in: assets },
      status: { in: ["queued", "running"] },
    },
  });
  expect(pending).toHaveLength(48);
  const seeding = seedingWithBudget(f.f.context);
  f.f.wire.control.allowSourceRemoval = true;
  expect(
    await providedAllowance((budget) =>
      seeding(budget).removeMediaTorrent(seed),
    ),
  ).toEqual({ status: "protected", reason: "source_dependencies_changed" });
  expect(f.f.wire.removals()).toBe(0);
  // Real Network lookup, native Files installation and exact text/hash assertions.
  // Only after those effects does the actual mature completion producer settle
  // the corresponding original queued commands, matching subtitle Workflow order.
  await assertAndInstallActualCaptions(f.f, attempt.id, 24, {
    targets: "already_queued",
    commands: pending.map((operation) => ({
      operationId: operation.id,
      payloadHash: identityHash(operation.payload),
    })),
  });
  const finish = createOutboxActivities(f.f.db, () =>
    Promise.reject(new Error("Completion cannot dispatch")),
  ).finishMediaOperation;
  for (const operation of pending)
    await finish({
      operationId: operation.id,
      status: "completed",
      reason: null,
    });
  expect(
    await f.f.db.operation.count({
      where: {
        id: { in: pending.map((operation) => operation.id) },
        status: "completed",
      },
    }),
  ).toBe(48);
  expect(
    await providedAllowance((budget) =>
      createSeedingActivities({
        ...f.f.context,
        serverMachineId: "different-configured-server",
        movieManagement: { execution: testPlexBindingExecution(), budget },
      }).evaluateMediaSeeding(seed),
    ),
  ).toEqual({ status: "protected", reason: "source_dependencies_changed" });
  expect(
    await providedAllowance((budget) =>
      createSeedingActivities({
        ...f.f.context,
        permittedSections: () => Promise.resolve({ movie: "1", series: "99" }),
        movieManagement: { execution: testPlexBindingExecution(), budget },
      }).evaluateMediaSeeding(seed),
    ),
  ).toEqual({ status: "protected", reason: "source_dependencies_changed" });
  await assertExhaustedBudgetBlocksSourceRemoval(seeding, seed, f.f.wire);
  expect(
    await providedAllowance((budget) =>
      seeding(budget).evaluateMediaSeeding(seed),
    ),
  ).toEqual({ status: "seeding", reason: "seeding_required" });
  f.f.wire.control.ratio = 1;
  await assertSeedRemovableAndRemoved(
    seeding,
    seed,
    f.f.wire,
    path.join(f.f.files.roots.tv.downloads, "media", attempt.id),
  );
  await assertCurrentShowBindings(f.f.db, f.plan, (entry) => entry.assetId);
  for (const asset of await f.f.db.libraryAsset.findMany({
    where: { id: { in: assets } },
  })) {
    expect(asset).toMatchObject({ state: "published", version: 0 });
    expect(await sha256File(workerFilePath(f.f.files, asset.path))).toBe(
      asset.checksum,
    );
  }
  expect(
    await f.f.db.subtitleAsset.count({
      where: {
        assetId: { in: assets },
        state: "installed",
        storageKind: "sidecar",
      },
    }),
  ).toBe(48);
  await assertTransitionImmutableAndRemovalIdempotent({
    db: f.f.db,
    attemptId: attempt.id,
    immutable,
    seeding,
    seed,
    wire: f.f.wire,
  });
}, 60_000);
