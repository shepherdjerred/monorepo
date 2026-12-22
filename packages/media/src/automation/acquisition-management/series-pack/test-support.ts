import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { expect } from "vitest";
import { z } from "zod";
import type { Database } from "#infrastructure/database.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import { createSeedingActivities } from "#automation/seeding.ts";
import { testPlexBindingExecution } from "#testing/plex-binding-execution.ts";
import { testPublicationExecution } from "#testing/publication-execution.ts";
import {
  originalAllowance,
  providedAllowance,
} from "#testing/series-workflow/per-episode/publication-acceptance.ts";
import { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import { readCurrentPlexBindings } from "#infrastructure/plex-binding/read.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import { nativeJson } from "#infrastructure/native-recovery/snapshots.ts";
import { sha256File } from "#filesystem/operations-io.ts";
import { workerFilePath } from "#automation/files/paths/locations.ts";
import type { FileContext } from "#automation/files/types.ts";
import { managedSeriesTestHarness } from "#automation/acquisition-management/test-support.ts";
import { PER_EPISODE_UPGRADE_BITRATE_KBPS } from "#testing/movie-video.ts";
import { createPerEpisodeMultiSeasonFixture } from "#testing/series-workflow/per-episode/fixture.ts";

export function perEpisodeSeriesPackTestHarness() {
  return managedSeriesTestHarness({
    upgradeBitrateKbps: PER_EPISODE_UPGRADE_BITRATE_KBPS,
  });
}

export function seedingWithBudget(context: MediaAutomationContext) {
  return (budget: PublicationAuthorityReadBudget) =>
    createSeedingActivities({
      ...context,
      movieManagement: { execution: testPlexBindingExecution(), budget },
    });
}

type SeedingFactory = ReturnType<typeof seedingWithBudget>;
type SeedInput = { operationId: string; torrentId: string };

export async function assertExhaustedBudgetBlocksSourceRemoval(
  seeding: SeedingFactory,
  seed: SeedInput,
  wire: { removals: () => number },
) {
  const exhausted = new PublicationAuthorityReadBudget();
  exhausted.consume(99);
  await expect(
    seeding(exhausted).removeMediaTorrent(seed),
  ).rejects.toMatchObject({
    code: "archive_transition_reconciliation_required",
  });
  expect(wire.removals()).toBe(0);
}

export async function assertSeedRemovableAndRemoved(
  seeding: SeedingFactory,
  seed: SeedInput,
  wire: { removals: () => number },
  isolatedPath: string,
) {
  expect(
    await providedAllowance((budget) =>
      seeding(budget).evaluateMediaSeeding(seed),
    ),
  ).toEqual({ status: "removable", reason: "obligations_satisfied" });
  expect(
    await providedAllowance((budget) =>
      seeding(budget).removeMediaTorrent(seed),
    ),
  ).toEqual({ status: "removed", reason: null });
  expect(wire.removals()).toBe(1);
  await expect(lstat(isolatedPath)).rejects.toMatchObject({ code: "ENOENT" });
}

export async function assertCurrentShowBindings<
  TEntry extends { mediaIds: readonly string[] },
>(
  db: Database,
  plan: readonly TEntry[],
  selectAssetId: (entry: TEntry) => string | null,
) {
  const inputs = plan.flatMap((entry) => {
    const assetId = selectAssetId(entry);
    return assetId === null
      ? []
      : entry.mediaIds.map((mediaId) => ({
          scope: { mediaId, edition: "default" as const },
          assetId,
          access: {
            serverMachineId: "fixture-server",
            sectionId: "2",
            sectionType: "show" as const,
          },
        }));
  });
  const current = await readCurrentPlexBindings(db, inputs);
  expect(current).toHaveLength(24);
  expect(current.every((read) => read.status === "current")).toBe(true);
}

export async function assertTransitionImmutableAndRemovalIdempotent(input: {
  db: Database;
  attemptId: string;
  immutable: unknown;
  seeding: SeedingFactory;
  seed: SeedInput;
  wire: { removals: () => number };
}) {
  const { db, attemptId, immutable, seeding, seed, wire } = input;
  expect(
    identityHash(
      nativeJson(
        await db.mediaPublicationTransition.findUniqueOrThrow({
          where: { attemptId },
        }),
      ),
    ),
  ).toBe(identityHash(nativeJson(immutable)));
  expect(
    await providedAllowance((budget) =>
      seeding(budget).removeMediaTorrent(seed),
    ),
  ).toEqual({ status: "removed", reason: null });
  expect(wire.removals()).toBe(1);
}

export async function revokeLastLeafAfterBatchZero<
  TInput extends { attemptId: string },
>(f: {
  input: TInput;
  facet: {
    publishSeriesPackMembersV1: (
      input: TInput & { batchIndex: number },
      execution: ReturnType<typeof testPublicationExecution>,
      budget: PublicationAuthorityReadBudget,
    ) => Promise<unknown>;
  };
  f: { db: Database; ids: readonly string[] };
}) {
  expect(
    await providedAllowance((budget) =>
      f.facet.publishSeriesPackMembersV1(
        { ...f.input, batchIndex: 0 },
        testPublicationExecution(),
        budget,
      ),
    ),
  ).toMatchObject({ status: "published" });
  const last = f.f.ids.at(-1);
  if (last === undefined)
    throw new Error("Actual series pack scope lost its last leaf");
  await f.f.db.mediaIntent.update({
    where: { mediaId_edition: { mediaId: last, edition: "default" } },
    data: { monitoring: false, generation: { increment: 1 } },
  });
  return last;
}

export async function assertOriginalAssetFilesSha256(
  f: {
    db: Database;
    originalAssetIds: readonly string[];
    files: FileContext;
  },
  originalBytes: Uint8Array,
) {
  const expected = createHash("sha256").update(originalBytes).digest("hex");
  const originals = await f.db.libraryAsset.findMany({
    where: { id: { in: [...f.originalAssetIds] } },
  });
  for (const asset of originals)
    expect(await sha256File(workerFilePath(f.files, asset.path))).toBe(
      expected,
    );
}

export async function assertTwoSeasonPlexPointers(
  db: Database,
  mediaIds: readonly string[],
  expectedCount: number,
) {
  const pointers = await db.plexBindingCurrent.findMany({
    where: { mediaId: { in: [...mediaIds] }, edition: "default" },
    include: { evidence: true },
  });
  expect(pointers).toHaveLength(expectedCount);
  expect(pointers.every((row) => row.evidence !== null)).toBe(true);
  expect(
    new Set(
      pointers.map(
        (row) =>
          z
            .object({
              hierarchy: z.object({
                season: z.object({ ratingKey: z.string() }),
              }),
            })
            .parse(row.evidence?.evidence).hierarchy.season.ratingKey,
      ),
    ).size,
  ).toBe(2);
}

export async function assertUnpublishedStagingState(
  db: Database,
  attemptId: string,
  originalAssetIds: readonly string[],
  options: { checkFilePlanNull?: boolean; checkNoTransition?: boolean } = {},
) {
  if (options.checkFilePlanNull !== false) {
    expect(
      await db.acquisitionAttempt.findUniqueOrThrow({
        where: { id: attemptId },
      }),
    ).toMatchObject({ filePlan: null });
  }
  expect(
    await db.assetCoverage.count({
      where: { assetId: { in: [...originalAssetIds] }, current: true },
    }),
  ).toBe(24);
  if (options.checkNoTransition === true) {
    expect(
      await db.mediaPublicationTransition.count({
        where: { attemptId },
      }),
    ).toBe(0);
  }
}

export async function assertFailedPlexTriggersRollback<
  TInput extends { attemptId: string },
>(f: {
  input: TInput;
  facet: {
    rollbackPublishedSeriesPackV1: (
      input: TInput,
      execution: ReturnType<typeof testPublicationExecution>,
      budget: PublicationAuthorityReadBudget,
    ) => Promise<unknown>;
  };
  f: {
    wire: { control: { rejectPublishedPlex?: boolean } };
    publication: {
      publishMediaToPlex: (input: TInput) => Promise<unknown>;
    };
  };
}) {
  f.f.wire.control.rejectPublishedPlex = true;
  expect(
    await originalAllowance(() => f.f.publication.publishMediaToPlex(f.input)),
  ).toMatchObject({ status: "blocked" });
  expect(
    await providedAllowance((budget) =>
      f.facet.rollbackPublishedSeriesPackV1(
        f.input,
        testPublicationExecution(),
        budget,
      ),
    ),
  ).toEqual({ status: "rolled_back" });
}

export async function readyPerEpisodePack(h: {
  database: () => Database;
  trackDirectory: (directory: string) => void;
  videos: () => { original: Uint8Array; upgrade: Uint8Array };
}) {
  const f = await createPerEpisodeMultiSeasonFixture(
    h.database(),
    h.trackDirectory,
    h.videos(),
  );
  const reserved = await originalAllowance(() =>
    f.acquired.reconcileMediaIntent(f.input),
  );
  expect(reserved).toMatchObject({ status: "acquire" });
  const input = {
    operationId: f.input.operationId,
    attemptId: z.uuid().parse(reserved.attemptId),
  };
  expect(
    await originalAllowance(() => f.acquired.submitMediaTorrent(input)),
  ).toEqual({
    status: "submitted",
    reason: null,
  });
  expect(
    await originalAllowance(() => f.acquired.observeMediaAcquisition(input)),
  ).toEqual({
    status: "ready",
    reason: "series_pack_publication_v1",
  });
  return { f, input };
}
