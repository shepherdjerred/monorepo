import { expect, test, vi } from "vitest";
import { automationTestHarness } from "#testing/automation.ts";
import { FilePlanEntrySchema } from "#shared/file-plan.ts";
import { readMediaUpgradePlanV1 } from "./plan.ts";
import type {
  UpgradeCanonicalProofV1,
  UpgradeExposureV1,
  UpgradeOverlapProofV1,
} from "./contract.ts";
import {
  consumeMediaUpgradeCanonicalProofV1,
  consumeMediaUpgradeProofV1,
  readConsumedMediaUpgradeCanonicalProofV1,
  readMediaUpgradeCanonicalProofV1,
  readMediaUpgradeExposureV1,
  readMediaUpgradeProofV1,
  recordMediaUpgradeExposureV1,
  recordMediaUpgradeCanonicalProofV1,
  recordMediaUpgradeProofV1,
} from "./store.ts";

const harness = automationTestHarness();
const exposure = (): UpgradeExposureV1 => ({
  schemaVersion: 1,
  operationId: crypto.randomUUID(),
  attemptId: crypto.randomUUID(),
  filePlanHash: "a".repeat(64),
  recoveryEpoch: 3,
  batchIndex: 0,
  entries: [
    {
      entryOperationId: "first-import",
      assetId: crypto.randomUUID(),
      candidatePath: "/data/movies/Film [media-first].mkv",
      predecessorPath: "/data/movies/Film.mkv",
    },
  ],
});

test("Files exposure replay preserves the exact completed Operation and rejects substituted paths", async () => {
  const db = harness.database();
  const stage = exposure();
  const receipt = await recordMediaUpgradeExposureV1(db, stage);
  expect(await recordMediaUpgradeExposureV1(db, stage)).toEqual(receipt);
  expect(await readMediaUpgradeExposureV1(db, stage, 0)).toEqual({
    ...receipt,
    exposure: stage,
  });
  await expect(
    recordMediaUpgradeExposureV1(db, {
      ...stage,
      entries: stage.entries.map((entry) => ({
        ...entry,
        candidatePath: "/data/movies/Foreign.mkv",
      })),
    }),
  ).rejects.toThrow("already recorded for different inputs");
  await db.operation.update({
    where: { id: receipt.receiptId },
    data: { result: { overwritten: true } },
  });
  await expect(readMediaUpgradeExposureV1(db, stage, 0)).rejects.toThrow(
    "Upgrade overlap receipt changed",
  );
});

function buildUpgradePlanEntry(input: {
  assetId?: string;
  mediaIds: string[];
  generations: Record<string, number>;
  fileName: string;
  aliasLibraryPath: string;
  operationId: string;
}) {
  return FilePlanEntrySchema.parse({
    assetId: input.assetId ?? crypto.randomUUID(),
    mediaIds: input.mediaIds,
    generations: input.generations,
    libraryKind: "tv",
    downloadPath: input.fileName,
    libraryPath: input.fileName,
    upgradeOverlap: {
      schemaVersion: 1,
      aliasLibraryPath: input.aliasLibraryPath,
    },
    checksum: "a".repeat(64),
    sizeBytes: "200",
    properties: {},
    operationId: input.operationId,
    previousAssetId: crypto.randomUUID(),
    previousChecksum: "b".repeat(64),
    previousVersion: 0,
    previousSidecars: [],
    embeddedSubtitles: [],
  });
}

test("the adopted coordinator can resume the birth plan and exact exposure without authorizing the previous coordinator", async () => {
  const db = harness.database();
  const { media, release, input } = await harness.fixture("upgrade-restart", {
    kind: "episode",
  });
  const { operationId, generation } = input;
  const sponsor = await db.mediaRequest.findFirstOrThrow({
    where: { mediaId: media.id },
  });
  const generations = { [media.id]: generation };
  const assetId = crypto.randomUUID();
  const planEntry = buildUpgradePlanEntry({
    assetId,
    mediaIds: [media.id],
    generations,
    fileName: "Episode.mkv",
    aliasLibraryPath: "Episode [media-restart].mkv",
    operationId: "import-restart",
  });
  const attempt = await db.acquisitionAttempt.create({
    data: {
      operationId,
      coordinatorOperationId: operationId,
      releaseId: release.id,
      sponsorRequestId: sponsor.id,
      mediaIds: [media.id],
      generations,
      state: "validating",
      filePlan: [planEntry],
    },
  });
  const originalInput = {
    operationId,
    attemptId: attempt.id,
    kind: "ordinary" as const,
  };
  const original = await readMediaUpgradePlanV1(db, originalInput);
  const recorded = await recordMediaUpgradeExposureV1(db, {
    ...original.scope,
    schemaVersion: 1,
    batchIndex: 0,
    entries: [
      {
        assetId,
        entryOperationId: planEntry.operationId,
        candidatePath: "/data/tv/Episode [media-restart].mkv",
        predecessorPath: "/data/tv/Episode.mkv",
      },
    ],
  });
  const newCoordinator = await db.operation.create({
    data: {
      kind: "reconcile_media",
      targetId: media.id,
      payload: { mediaId: media.id, generation },
    },
  });
  await db.acquisitionAttempt.update({
    where: { id: attempt.id },
    data: { coordinatorOperationId: newCoordinator.id },
  });
  await expect(readMediaUpgradePlanV1(db, originalInput)).rejects.toThrow(
    "scope_changed",
  );
  const resumed = await readMediaUpgradePlanV1(db, {
    ...originalInput,
    operationId: newCoordinator.id,
  });
  expect(resumed.coordinatorOperationId).toBe(newCoordinator.id);
  expect(resumed.scope).toEqual(original.scope);
  expect(resumed.scope.operationId).toBe(operationId);
  expect(await readMediaUpgradeExposureV1(db, resumed.scope, 0)).toMatchObject(
    recorded,
  );
});

test("readMediaUpgradePlanV1 accepts a partial cour upgrade subset while still requiring generations for every attempt mediaId", async () => {
  const db = harness.database();
  const { media, series, release, input } = await harness.fixture(
    "upgrade-partial-cour",
    { kind: "episode" },
  );
  if (series === null) throw new Error("Missing series fixture");
  const uncovered = await db.mediaItem.create({
    data: {
      kind: "episode",
      title: "Cour 2 Episode",
      parentId: series.id,
      seasonNumber: 1,
      episodeNumber: 25,
    },
  });
  const { operationId, generation } = input;
  const sponsor = await db.mediaRequest.findFirstOrThrow({
    where: { mediaId: media.id },
  });
  const attemptMediaIds = [media.id, uncovered.id];
  const generations = { [media.id]: generation, [uncovered.id]: 0 };
  const makePlanEntry = (
    coveredIds: string[],
    entryGenerations = generations,
  ) =>
    buildUpgradePlanEntry({
      mediaIds: coveredIds,
      generations: entryGenerations,
      fileName: "Episode-01.mkv",
      aliasLibraryPath: "Episode-01 [media-cour1].mkv",
      operationId: `import-${crypto.randomUUID()}`,
    });
  const attempt = await db.acquisitionAttempt.create({
    data: {
      operationId,
      coordinatorOperationId: operationId,
      releaseId: release.id,
      sponsorRequestId: sponsor.id,
      mediaIds: attemptMediaIds,
      generations,
      state: "validating",
      filePlan: [makePlanEntry([media.id])],
    },
  });
  const plan = await readMediaUpgradePlanV1(db, {
    operationId,
    attemptId: attempt.id,
    kind: "ordinary",
  });
  expect(plan.entries).toHaveLength(1);
  expect(plan.entries[0]?.mediaIds).toEqual([media.id]);
  expect(plan.scopes.map((scope) => scope.mediaId)).toEqual(attemptMediaIds);

  // Missing an uncovered attempt mediaId in generations must still fail.
  await db.acquisitionAttempt.update({
    where: { id: attempt.id },
    data: { generations: { [media.id]: generation } },
  });
  await expect(
    readMediaUpgradePlanV1(db, {
      operationId,
      attemptId: attempt.id,
      kind: "ordinary",
    }),
  ).rejects.toThrow("scope_changed");

  // Unknown mediaId in filePlan must still fail.
  await db.acquisitionAttempt.update({
    where: { id: attempt.id },
    data: {
      generations,
      filePlan: [makePlanEntry([crypto.randomUUID()])],
    },
  });
  await expect(
    readMediaUpgradePlanV1(db, {
      operationId,
      attemptId: attempt.id,
      kind: "ordinary",
    }),
  ).rejects.toThrow("scope_changed");
});

function proofFixture(
  stage: UpgradeExposureV1,
  reference: UpgradeOverlapProofV1["exposure"][number],
  now: number,
): UpgradeOverlapProofV1 {
  const first = stage.entries[0];
  if (first?.predecessorPath == null)
    throw new Error("Replacement fixture omitted predecessor");
  const scope = {
    mediaId: crypto.randomUUID(),
    edition: "default" as const,
  };
  return {
    schemaVersion: 1,
    operationId: stage.operationId,
    attemptId: stage.attemptId,
    filePlanHash: stage.filePlanHash,
    recoveryEpoch: stage.recoveryEpoch,
    exposure: [reference],
    stateHash: "b".repeat(64),
    observedAtMs: now - 500,
    verifiedAtMs: now - 250,
    expiresAtMs: now + 1000,
    access: {
      serverMachineId: "fixture-server",
      sectionId: "1",
      sectionType: "movie",
    },
    inventoryHash: "c".repeat(64),
    entries: [
      {
        ...first,
        members: [
          {
            scope,
            predecessor: {
              ratingKey: "9",
              part: { id: "10", file: first.predecessorPath, sizeBytes: "100" },
            },
            predecessorBinding: {
              ratingKey: "9",
              partKey: "10",
              sectionKey: "1",
              filePath: first.predecessorPath,
            },
            candidate: {
              ratingKey: "9",
              part: { id: "11", file: first.candidatePath, sizeBytes: "200" },
            },
          },
        ],
      },
    ],
  };
}

test("first consumption requires a fresh exact proof and durable retries retain the same verified overlap", async () => {
  const db = harness.database();
  const stage = exposure();
  const reference = await recordMediaUpgradeExposureV1(db, stage);
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    const proof = proofFixture(stage, reference, now);
    const issued = await recordMediaUpgradeProofV1(db, proof);
    const current = await readMediaUpgradeProofV1(db, stage);
    expect(current).toEqual({ ...issued, proof });
    const confirm = vi.fn(() => Promise.resolve());
    clock.mockReturnValue(now + 2000);
    expect(await consumeMediaUpgradeProofV1(db, stage, confirm)).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
    clock.mockReturnValue(now);
    expect(await consumeMediaUpgradeProofV1(db, stage, confirm)).toEqual(
      current,
    );
    expect(confirm).toHaveBeenCalledExactlyOnceWith(proof);
    clock.mockReturnValue(now + 2000);
    expect(await consumeMediaUpgradeProofV1(db, stage, confirm)).toEqual(
      current,
    );
    expect(confirm).toHaveBeenCalledTimes(1);
  } finally {
    clock.mockRestore();
  }
});

test("a canonical successor receipt must descend from the exact consumed overlap", async () => {
  const db = harness.database();
  const stage = exposure();
  const reference = await recordMediaUpgradeExposureV1(db, stage);
  const now = Date.now();
  const overlap = {
    ...proofFixture(stage, reference, now),
    expiresAtMs: now + 60_000,
  };
  const issued = await recordMediaUpgradeProofV1(db, overlap);
  const first = overlap.entries[0];
  const member = first?.members[0];
  if (member === undefined || first?.predecessorPath == null)
    throw new Error("Canonical proof fixture omitted the replacement");
  const { entries: _entries, exposure: _exposure, ...basis } = overlap;
  const proof: UpgradeCanonicalProofV1 = {
    ...basis,
    overlap: issued,
    entries: [
      {
        entryOperationId: first.entryOperationId,
        assetId: first.assetId,
        canonicalPath: first.predecessorPath,
        aliasPath: first.candidatePath,
        members: [
          {
            scope: member.scope,
            canonical: {
              ratingKey: member.candidate.ratingKey,
              part: { ...member.candidate.part, file: first.predecessorPath },
            },
            alias: null,
          },
        ],
      },
    ],
  };
  await expect(recordMediaUpgradeCanonicalProofV1(db, proof)).rejects.toThrow(
    "lost its consumed overlap",
  );
  await consumeMediaUpgradeProofV1(db, stage, () => Promise.resolve());
  const completed = await recordMediaUpgradeCanonicalProofV1(db, proof);
  expect(await readMediaUpgradeCanonicalProofV1(db, stage)).toEqual({
    ...completed,
    proof,
  });
  const confirm = vi.fn(() => Promise.resolve());
  expect(await consumeMediaUpgradeCanonicalProofV1(db, stage, confirm)).toEqual(
    {
      ...completed,
      proof,
    },
  );
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 60_001);
  try {
    expect(await readConsumedMediaUpgradeCanonicalProofV1(db, stage)).toEqual({
      ...completed,
      proof,
    });
    expect(
      await consumeMediaUpgradeCanonicalProofV1(db, stage, confirm),
    ).toEqual({
      ...completed,
      proof,
    });
    expect(confirm).toHaveBeenCalledTimes(2);
  } finally {
    clock.mockRestore();
  }
});
