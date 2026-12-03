import { z } from "zod";
import type { AcquisitionAttempt, Prisma } from "#generated/prisma/client.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import { FilePlanEntrySchema, GenerationsSchema } from "#shared/file-plan.ts";
import { MovieFilePlanSchema } from "#shared/movie-editions/management/contracts.ts";
import type { MediaUpgradeAttemptV1 } from "#shared/acquisition/upgrade-overlap.ts";
import { seriesPackIdentityV1 } from "#shared/acquisition/library-management.ts";
import { MovieEditionKeySchema } from "#shared/movie-editions/registry.ts";
import {
  PlexBindingScopeSchema,
  plexScopeKey,
  type PlexAccess,
  type PlexBindingRead,
} from "#shared/plex-binding/contract.ts";
import {
  readCurrentPlexBindings,
  readPlexPhysicalGroup,
} from "#infrastructure/plex-binding/read.ts";
import { readPlexCanonicalTargets } from "#infrastructure/plex-binding/canonical.ts";
import { PlexBindingProtection } from "#infrastructure/plex-binding/errors.ts";
import { loadSeriesPackStagingSealV1 } from "#infrastructure/acquisition-identity/series-pack/staging/seal.ts";
import { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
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

function sealedEntries(
  attempt: AcquisitionAttempt,
  input: MediaUpgradeAttemptV1,
): Entry[] {
  if (input.kind !== "movie") {
    if (attempt.edition !== "default")
      throw new UpgradeOverlapObsolete("scope_changed");
    return FilePlan.parse(attempt.filePlan);
  }
  const movie = MovieFilePlanSchema.parse(attempt.filePlan);
  if (
    movie.attemptId !== attempt.id ||
    attempt.edition !== input.scope.edition ||
    identityHash(movie.scope) !== identityHash(input.scope)
  )
    throw new UpgradeOverlapObsolete("scope_changed");
  return FilePlan.parse(movie.entries);
}

export async function readMediaUpgradePlanV1(
  tx: Prisma.TransactionClient,
  input: MediaUpgradeAttemptV1,
  budget = new PublicationAuthorityReadBudget(),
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
  const entries = sealedEntries(attempt, input);
  // An adopted retry has its own authority at the command boundary. The
  // exposure and consumption records belong to the immutable acquisition.
  const scope = UpgradeOverlapScopeV1Schema.parse({
    operationId: attempt.operationId,
    attemptId: attempt.id,
    filePlanHash: identityHash(attempt.filePlan),
    recoveryEpoch: attempt.recoveryEpoch,
  });
  const edition = MovieEditionKeySchema.parse(attempt.edition);
  const generations = GenerationsSchema.parse(attempt.generations);
  assertPlanCoverage(entries, attempt.mediaIds, generations);
  const sectionType = entries[0]?.libraryKind === "movies" ? "movie" : "show";
  if (input.kind !== "movie") {
    const packed = seriesPackIdentityV1(attempt.identityEvidence) !== null;
    if (packed !== (input.kind === "series-pack"))
      throw new UpgradeOverlapObsolete("scope_changed");
  }
  if (input.kind === "series-pack") {
    const seal = await loadSeriesPackStagingSealV1(tx, attempt.id, budget);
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

async function recordedExposures(
  tx: Prisma.TransactionClient,
  plan: Plan,
  budget: PublicationAuthorityReadBudget,
) {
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
      budget,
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
  budget: PublicationAuthorityReadBudget,
) {
  await assertCurrentTargets(tx, plan, "validating");
  const { entries, references: exposure } = await recordedExposures(
    tx,
    plan,
    budget,
  );
  const canonicalTargets = await readPlexCanonicalTargets(tx, plan.scopes);
  const canonical = new Map(
    canonicalTargets.map((row) => [row.scope.mediaId, row]),
  );
  const coverage = await tx.assetCoverage.findMany({
    where: { OR: plan.scopes, current: true },
    select: { mediaId: true, edition: true, assetId: true },
  });
  const bindings = await readPredecessorBindings(tx, plan, access);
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
      bindings,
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

async function readPredecessorBindings(
  tx: Prisma.TransactionClient,
  plan: Plan,
  access: PlexAccess,
) {
  const scopes = new Map(plan.scopes.map((scope) => [scope.mediaId, scope]));
  const reads = plan.entries.flatMap(({ previousAssetId, mediaIds }) =>
    previousAssetId === null
      ? []
      : mediaIds.map((mediaId) => {
          const scope = scopes.get(mediaId);
          if (scope === undefined)
            throw new UpgradeOverlapObsolete("scope_changed");
          return { scope, assetId: previousAssetId, access };
        }),
  );
  // This is the complete current operational snapshot under the sealed
  // 100-member plan. Historical receipt/provenance reads use one separate budget.
  const bindings = await readCurrentPlexBindings(tx, reads);
  return new Map(
    reads.map(({ scope }, index) => {
      const binding = bindings[index];
      if (binding === undefined)
        throw new Error("Current binding snapshot omitted an upgrade member");
      return [plexScopeKey(scope), binding];
    }),
  );
}

function currentPredecessor(input: {
  entry: Entry;
  path: string | null;
  scopes: Plan["scopes"];
  epoch: number;
  bindings: ReadonlyMap<string, PlexBindingRead>;
}) {
  const { entry, path: predecessorPath, scopes, epoch, bindings } = input;
  if (predecessorPath === null || entry.previousAssetId === null) return null;
  const assetId = entry.previousAssetId;
  const members = scopes.map((scope) => {
    const binding = bindings.get(plexScopeKey(scope));
    if (binding === undefined)
      throw new Error("Current predecessor binding omitted an upgrade member");
    if (binding.status !== "current")
      throw new PlexBindingProtection(binding.reason);
    const { group, item } = binding.association;
    if (
      group.assetId !== assetId ||
      group.assetVersion !== entry.previousVersion ||
      group.ownershipEpoch !== epoch ||
      group.checksum !== entry.previousChecksum ||
      group.canonicalPath !== predecessorPath ||
      identityHash(group.coverage.map((member) => plexScopeKey(member))) !==
        identityHash(scopes.map((member) => plexScopeKey(member)).sort())
    )
      throw new UpgradeOverlapObsolete("scope_changed");
    return {
      binding: binding.snapshot,
      predecessor: {
        ratingKey: item.ratingKey,
        partId: item.media[0].parts[0].id,
      },
      sizeBytes: group.sizeBytes,
    };
  });
  const sizeBytes = members[0]?.sizeBytes;
  if (sizeBytes === undefined)
    throw new UpgradeOverlapObsolete("scope_changed");
  return { members, file: { path: predecessorPath, sizeBytes } };
}

/** Call under Files' real authority locks just before first consumption. */
export async function assertMediaUpgradeProofCurrentV1(
  tx: Prisma.TransactionClient,
  input: MediaUpgradeAttemptV1,
  proof: UpgradeOverlapProofV1,
  budget = new PublicationAuthorityReadBudget(),
) {
  const plan = await readMediaUpgradePlanV1(tx, input, budget);
  if (
    !sameUpgradeOverlapScopeV1(plan.scope, proof) ||
    plan.sectionType !== proof.access.sectionType
  )
    throw new UpgradeOverlapObsolete("scope_changed");
  const state = await readMediaUpgradeObservationStateV1(
    tx,
    plan,
    proof.access,
    budget,
  );
  if (identityHash(state) !== proof.stateHash)
    throw new UpgradeOverlapObsolete("binding_changed");
}

export async function readMediaUpgradeCanonicalStateV1(
  tx: Prisma.TransactionClient,
  plan: Plan,
  budget: PublicationAuthorityReadBudget,
) {
  await assertCurrentTargets(tx, plan, "imported");
  const overlap = await readConsumedMediaUpgradeProofV1(tx, plan.scope, budget);
  if (overlap === null)
    throw new UpgradeOverlapObsolete("upgrade_overlap_not_consumed");
  const exposed = await recordedExposures(tx, plan, budget);
  if (identityHash(exposed.references) !== identityHash(overlap.proof.exposure))
    throw new UpgradeOverlapObsolete("scope_changed");
  const canonical = await readPlexCanonicalTargets(tx, plan.scopes);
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
    const { asset, group } = await readPlexPhysicalGroup(tx, entry.assetId);
    const targets = canonical.filter((target) =>
      entry.mediaIds.includes(target.scope.mediaId),
    );
    const canonicalPath = `${exposed.root}/${entry.libraryPath}`;
    if (
      asset.state !== "published" ||
      group.checksum !== entry.checksum ||
      group.ownershipEpoch !== plan.scope.recoveryEpoch ||
      group.canonicalPath !== canonicalPath ||
      group.sizeBytes !== entry.sizeBytes ||
      targets.length !== entry.mediaIds.length ||
      identityHash(group.coverage.map((scope) => plexScopeKey(scope))) !==
        identityHash(targets.map(({ scope }) => plexScopeKey(scope)).sort())
    )
      throw new UpgradeOverlapObsolete("scope_changed");
    prepared.push({
      entryOperationId: entry.operationId,
      assetId: entry.assetId,
      canonical: { path: canonicalPath, sizeBytes: group.sizeBytes },
      alias: { path: staged.candidatePath, sizeBytes: group.sizeBytes },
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
      group,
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
  budget = new PublicationAuthorityReadBudget(),
) {
  const plan = await readMediaUpgradePlanV1(tx, input, budget);
  if (
    !sameUpgradeOverlapScopeV1(plan.scope, proof) ||
    plan.sectionType !== proof.access.sectionType
  )
    throw new UpgradeOverlapObsolete("scope_changed");
  const state = await readMediaUpgradeCanonicalStateV1(tx, plan, budget);
  if (
    identityHash(state.access) !== identityHash(proof.access) ||
    identityHash(state) !== proof.stateHash
  )
    throw new UpgradeOverlapObsolete("binding_changed");
}
