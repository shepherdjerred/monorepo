import { z } from "zod";
import type { AcquisitionAttempt, Prisma } from "#generated/prisma/client.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import { FilePlanEntrySchema, GenerationsSchema } from "#shared/file-plan.ts";
import type { MediaUpgradeAttemptV1 } from "#shared/acquisition/upgrade-overlap.ts";
import { seriesPackIdentityV1 } from "#shared/acquisition/library-management.ts";
import type { PlexAccess } from "#shared/plex-events/contract.ts";
import {
  PlexBindingScopeSchema,
  plexScopeKey,
} from "#automation/publication/association/types.ts";
import { loadSeriesPackStagingSealV1 } from "#infrastructure/acquisition-identity/series-pack/staging/seal.ts";
import {
  currentPredecessor,
  readCanonicalTargets,
  readPredecessorBindings,
} from "./canonical-targets.ts";
import {
  UPGRADE_OVERLAP_BATCH_SIZE,
  UpgradeOverlapScopeV1Schema,
  type UpgradeCanonicalProofV1,
  type UpgradeExposureV1,
  type UpgradeOverlapProofV1,
} from "./contract.ts";
import {
  readConsumedMediaUpgradeProofV1,
  readMediaUpgradeExposureV1,
  sameUpgradeOverlapScopeV1,
} from "./store.ts";
import { upgradeExposureRoot } from "./paths.ts";

export class UpgradeOverlapObsolete extends Error {}
export class UpgradeExposureIncomplete extends Error {}

type Entry = z.infer<typeof FilePlanEntrySchema>;
const FilePlan = z.array(FilePlanEntrySchema).min(1).max(100);

function sealedEntries(attempt: AcquisitionAttempt): Entry[] {
  if (attempt.edition !== "default")
    throw new UpgradeOverlapObsolete("scope_changed");
  return FilePlan.parse(attempt.filePlan);
}

export async function readMediaUpgradePlanV1(
  tx: Prisma.TransactionClient,
  input: MediaUpgradeAttemptV1,
) {
  const attempt = await tx.acquisitionAttempt.findUnique({
    where: { id: input.attemptId },
  });
  if (attempt?.filePlan == null)
    throw new UpgradeOverlapObsolete("scope_changed");
  const coordinatorOperationId =
    attempt.coordinatorOperationId ?? attempt.operationId;
  if (coordinatorOperationId !== input.operationId)
    throw new UpgradeOverlapObsolete("scope_changed");
  const entries = sealedEntries(attempt);
  // An adopted retry has its own authority at the command boundary. The
  // exposure and consumption records belong to the immutable acquisition.
  const scope = UpgradeOverlapScopeV1Schema.parse({
    operationId: attempt.operationId,
    attemptId: attempt.id,
    filePlanHash: identityHash(attempt.filePlan),
    recoveryEpoch: attempt.recoveryEpoch,
  });
  const edition = "default" as const;
  const generations = GenerationsSchema.parse(attempt.generations);
  assertPlanCoverage(entries, attempt.mediaIds, generations);
  const sectionType = entries[0]?.libraryKind === "movies" ? "movie" : "show";
  const packed = seriesPackIdentityV1(attempt.identityEvidence) !== null;
  if (packed !== (input.kind === "series-pack"))
    throw new UpgradeOverlapObsolete("scope_changed");
  if (input.kind === "series-pack") {
    const seal = await loadSeriesPackStagingSealV1(tx, attempt.id);
    if (
      sectionType !== "show" ||
      seal?.seal.scope.attemptOperationId !== attempt.operationId ||
      seal.seal.filePlanHash !== scope.filePlanHash ||
      seal.seal.scope.recoveryEpoch !== scope.recoveryEpoch ||
      seal.seal.scope.identityHash !== identityHash(attempt.identityEvidence) ||
      seal.seal.scope.generationsHash !== identityHash(attempt.generations)
    )
      throw new UpgradeOverlapObsolete("scope_changed");
  }
  return {
    attemptState: attempt.state,
    coordinatorOperationId,
    scope,
    entries,
    generations,
    sectionType,
    scopes: attempt.mediaIds.map((mediaId) =>
      PlexBindingScopeSchema.parse({ mediaId, edition }),
    ),
  } as const;
}

type Plan = Awaited<ReturnType<typeof readMediaUpgradePlanV1>>;

function assertPlanCoverage(
  entries: readonly Entry[],
  mediaIds: string[],
  generations: Record<string, number>,
) {
  const coverage = entries.flatMap((entry) => entry.mediaIds);
  const first = entries[0];
  if (
    first === undefined ||
    entries.some((entry) => entry.libraryKind !== first.libraryKind) ||
    !entries.some((entry) => entry.upgradeOverlap !== undefined) ||
    new Set(entries.map((entry) => entry.assetId)).size !== entries.length ||
    new Set(entries.map((entry) => entry.operationId)).size !==
      entries.length ||
    new Set(coverage).size !== coverage.length ||
    identityHash([...coverage].sort()) !== identityHash([...mediaIds].sort()) ||
    identityHash(Object.keys(generations).sort()) !==
      identityHash([...coverage].sort()) ||
    entries.some((entry) =>
      entry.mediaIds.some((id) => generations[id] !== entry.generations[id]),
    )
  )
    throw new UpgradeOverlapObsolete("scope_changed");
}

async function recordedExposures(tx: Prisma.TransactionClient, plan: Plan) {
  const references = [];
  const entries: UpgradeExposureV1["entries"] = [];
  const roots = new Set<string>();
  for (
    let offset = 0;
    offset < plan.entries.length;
    offset += UPGRADE_OVERLAP_BATCH_SIZE
  ) {
    const batchIndex = offset / UPGRADE_OVERLAP_BATCH_SIZE;
    const expected = plan.entries.slice(
      offset,
      offset + UPGRADE_OVERLAP_BATCH_SIZE,
    );
    const recorded = await readMediaUpgradeExposureV1(
      tx,
      plan.scope,
      batchIndex,
    );
    if (recorded === null)
      throw new UpgradeExposureIncomplete("upgrade_exposure_incomplete");
    if (recorded.exposure.entries.length !== expected.length)
      throw new UpgradeOverlapObsolete("scope_changed");
    for (const [index, exposed] of recorded.exposure.entries.entries()) {
      const entry = expected[index];
      if (entry === undefined)
        throw new UpgradeOverlapObsolete("scope_changed");
      const root = upgradeExposureRoot(entry, exposed);
      if (root === null) throw new UpgradeOverlapObsolete("scope_changed");
      roots.add(root);
      entries.push(exposed);
    }
    references.push({
      receiptId: recorded.receiptId,
      receiptHash: recorded.receiptHash,
    });
  }
  const root = roots.values().next().value;
  if (root === undefined || roots.size !== 1)
    throw new UpgradeOverlapObsolete("scope_changed");
  const paths = [
    ...entries.map(({ candidatePath }) => candidatePath),
    ...plan.entries.map(({ libraryPath }) => `${root}/${libraryPath}`),
  ];
  if (new Set(paths).size !== paths.length)
    throw new UpgradeOverlapObsolete("scope_changed");
  return { references, entries, root };
}

async function assertCurrentTargets(
  tx: Prisma.TransactionClient,
  plan: Plan,
  state: "validating" | "imported",
) {
  if (plan.attemptState !== state)
    throw new UpgradeOverlapObsolete("acquisition_obsolete");
  const targets = await tx.mediaIntent.findMany({
    where: { OR: plan.scopes },
    select: {
      mediaId: true,
      generation: true,
      automationEpoch: true,
      desiredPresence: true,
      monitoring: true,
    },
  });
  const reservations = await tx.acquisitionReservation.findMany({
    where: { attemptId: plan.scope.attemptId },
    select: { mediaId: true, edition: true, generation: true },
  });
  if (
    targets.length !== plan.scopes.length ||
    targets.some(
      (target) =>
        target.generation !== plan.generations[target.mediaId] ||
        target.automationEpoch !== plan.scope.recoveryEpoch ||
        !target.desiredPresence ||
        !target.monitoring,
    ) ||
    reservations.length !== plan.scopes.length ||
    reservations.some(
      (reservation) =>
        reservation.edition !== plan.scopes[0]?.edition ||
        reservation.generation !== plan.generations[reservation.mediaId],
    )
  )
    throw new UpgradeOverlapObsolete("acquisition_obsolete");
}

export async function readMediaUpgradeObservationStateV1(
  tx: Prisma.TransactionClient,
  plan: Plan,
  access: PlexAccess,
) {
  await assertCurrentTargets(tx, plan, "validating");
  const { entries, references: exposure } = await recordedExposures(tx, plan);
  const canonicalTargets = await readCanonicalTargets(
    tx,
    plan.scopes,
    () => new UpgradeOverlapObsolete("scope_changed"),
  );
  const canonical = new Map(
    canonicalTargets.map((row) => [row.scope.mediaId, row]),
  );
  const coverage = await tx.assetCoverage.findMany({
    where: { OR: plan.scopes, current: true },
    select: { mediaId: true, edition: true, assetId: true },
  });
  const bindings = await readPredecessorBindings(tx, plan.entries, access);
  const previousAssetIds = [
    ...new Set(
      plan.entries.flatMap((entry) =>
        entry.previousAssetId === null ? [] : [entry.previousAssetId],
      ),
    ),
  ];
  const previousAssetRows = await tx.libraryAsset.findMany({
    where: { id: { in: previousAssetIds } },
    include: { coverage: { where: { current: true } } },
  });
  const previousAssets = new Map(
    previousAssetRows.map((asset) => [asset.id, asset]),
  );
  const prepared = [];
  for (const [index, entry] of plan.entries.entries()) {
    const planned = entries[index];
    if (planned === undefined)
      throw new Error("Complete exposure lost its original entry");
    const targets = entry.mediaIds.map((id) => {
      const target = canonical.get(id);
      if (target === undefined)
        throw new UpgradeOverlapObsolete("scope_changed");
      return target;
    });
    for (const target of targets) {
      const current = coverage.filter(
        (item) => plexScopeKey(item) === plexScopeKey(target.scope),
      );
      if (
        current.length > 1 ||
        (current[0]?.assetId ?? null) !== entry.previousAssetId
      )
        throw new UpgradeOverlapObsolete("scope_changed");
    }
    const group = currentPredecessor({
      entry,
      path: planned.predecessorPath,
      scopes: targets.map((target) => target.scope),
      epoch: plan.scope.recoveryEpoch,
      access,
      bindings,
      onInvalidScope: () => new UpgradeOverlapObsolete("scope_changed"),
      previousAsset:
        entry.previousAssetId === null
          ? undefined
          : previousAssets.get(entry.previousAssetId),
    });
    prepared.push({
      planned,
      candidate: { path: planned.candidatePath, sizeBytes: entry.sizeBytes },
      predecessor: group?.file ?? null,
      members: targets.map((target, leafIndex) => ({
        target,
        predecessor: group?.members[leafIndex]?.predecessor ?? null,
        binding: group?.members[leafIndex]?.binding ?? null,
      })),
    });
  }
  return { exposure, prepared };
}

/** Call under Files' real authority locks just before first consumption. */
export async function assertMediaUpgradeProofCurrentV1(
  tx: Prisma.TransactionClient,
  input: MediaUpgradeAttemptV1,
  proof: UpgradeOverlapProofV1,
) {
  const plan = await readMediaUpgradePlanV1(tx, input);
  if (
    !sameUpgradeOverlapScopeV1(plan.scope, proof) ||
    plan.sectionType !== proof.access.sectionType
  )
    throw new UpgradeOverlapObsolete("scope_changed");
  const state = await readMediaUpgradeObservationStateV1(
    tx,
    plan,
    proof.access,
  );
  if (identityHash(state) !== proof.stateHash)
    throw new UpgradeOverlapObsolete("binding_changed");
}

export async function readMediaUpgradeCanonicalStateV1(
  tx: Prisma.TransactionClient,
  plan: Plan,
) {
  await assertCurrentTargets(tx, plan, "imported");
  const overlap = await readConsumedMediaUpgradeProofV1(tx, plan.scope);
  if (overlap === null)
    throw new UpgradeOverlapObsolete("upgrade_overlap_not_consumed");
  const exposed = await recordedExposures(tx, plan);
  if (identityHash(exposed.references) !== identityHash(overlap.proof.exposure))
    throw new UpgradeOverlapObsolete("scope_changed");
  const canonical = await readCanonicalTargets(
    tx,
    plan.scopes,
    () => new UpgradeOverlapObsolete("scope_changed"),
  );
  const prepared = [];
  for (const [index, entry] of plan.entries.entries()) {
    const staged = exposed.entries[index];
    const original = overlap.proof.entries[index];
    if (staged === undefined)
      throw new Error("Imported upgrade lost its exposure entry");
    if (
      original?.assetId !== entry.assetId ||
      original.entryOperationId !== entry.operationId ||
      original.candidatePath !== staged.candidatePath
    )
      throw new UpgradeOverlapObsolete("scope_changed");
    const asset = await tx.libraryAsset.findUniqueOrThrow({
      where: { id: entry.assetId },
      include: { coverage: { where: { current: true } } },
    });
    const targets = canonical.filter((target) =>
      entry.mediaIds.includes(target.scope.mediaId),
    );
    const canonicalPath = `${exposed.root}/${entry.libraryPath}`;
    const sizeBytes = asset.sizeBytes.toString();
    if (
      asset.state !== "published" ||
      asset.checksum !== entry.checksum ||
      asset.ownershipEpoch !== plan.scope.recoveryEpoch ||
      asset.path !== canonicalPath ||
      sizeBytes !== entry.sizeBytes ||
      targets.length !== entry.mediaIds.length ||
      identityHash(
        asset.coverage.map((scope) => plexScopeKey(scope)).sort(),
      ) !== identityHash(targets.map(({ scope }) => plexScopeKey(scope)).sort())
    )
      throw new UpgradeOverlapObsolete("scope_changed");
    prepared.push({
      entryOperationId: entry.operationId,
      assetId: entry.assetId,
      canonical: { path: canonicalPath, sizeBytes },
      alias: { path: staged.candidatePath, sizeBytes },
      members: targets.map((target) => {
        const member = original.members.find(
          ({ scope }) => plexScopeKey(scope) === plexScopeKey(target.scope),
        );
        if (member === undefined)
          throw new UpgradeOverlapObsolete("scope_changed");
        const old = member.predecessor;
        return {
          target,
          ...(old === null
            ? {}
            : {
                predecessor: {
                  ratingKey: old.ratingKey,
                  partId: old.part.id,
                  sizeBytes: old.part.sizeBytes,
                },
              }),
        };
      }),
    });
  }
  return {
    overlap: { receiptId: overlap.receiptId, receiptHash: overlap.receiptHash },
    access: overlap.proof.access,
    prepared,
  };
}

/** Alias cleanup requires a current canonical observation of this exact imported successor. */
export async function assertMediaUpgradeCanonicalProofCurrentV1(
  tx: Prisma.TransactionClient,
  input: MediaUpgradeAttemptV1,
  proof: UpgradeCanonicalProofV1,
) {
  const plan = await readMediaUpgradePlanV1(tx, input);
  if (
    !sameUpgradeOverlapScopeV1(plan.scope, proof) ||
    plan.sectionType !== proof.access.sectionType
  )
    throw new UpgradeOverlapObsolete("scope_changed");
  const state = await readMediaUpgradeCanonicalStateV1(tx, plan);
  if (
    identityHash(state.access) !== identityHash(proof.access) ||
    identityHash(state) !== proof.stateHash
  )
    throw new UpgradeOverlapObsolete("binding_changed");
}
