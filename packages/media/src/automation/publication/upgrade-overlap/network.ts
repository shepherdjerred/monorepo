import type { MediaAutomationContext } from "#automation/context.ts";
import { serializable } from "#automation/store.ts";
import {
  MediaUpgradeVerificationInputV1Schema,
  type MediaUpgradeAttemptV1,
  type MediaUpgradeVerificationInputV1,
  type MediaUpgradeVerificationV1,
} from "#shared/acquisition/upgrade-overlap.ts";
import type { Prisma } from "#generated/prisma/client.ts";
import type { PlexBindingExecution } from "#shared/plex-binding/activities.ts";
import {
  PlexAccessSchema,
  plexScopeKey,
  type PlexAccess,
} from "#shared/plex-binding/contract.ts";
import type { PlexItem } from "#integrations/plex.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import { assertMediaUpgradeExposureActiveV1 } from "./cancellation.ts";
import { lockAcquisitionMedia } from "#infrastructure/acquisition-identity/locks.ts";
import { lockMovieCommand } from "#infrastructure/movie-editions/locks.ts";
import { PlexBindingProtection } from "#infrastructure/plex-binding/errors.ts";
import { plexBindingFreshness } from "#infrastructure/plex-binding/freshness.ts";
import {
  lockRuntimeAuthority,
  runtimeAuthority,
} from "#infrastructure/handoff/authority.ts";
import { NativeArchiveScopeProtection } from "#infrastructure/native-archive/errors.ts";
import { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import {
  assertAssociationActive,
  plexRead,
} from "#automation/publication/association/io.ts";
import {
  readHierarchy,
  readMetadata,
} from "#automation/publication/association/hierarchy.ts";
import {
  readSections,
  scanInventory,
  type InventoryItem,
} from "#automation/publication/association/scan.ts";
import { projectMovieEditionItem } from "#automation/publication/association/projection.ts";
import {
  matchCanonicalReplacementParts,
  matchReplacementParts,
} from "#automation/publication/association/replacement-parts.ts";
import type {
  AssociationContext,
  VideoSection,
} from "#automation/publication/association/types.ts";
import {
  readMediaUpgradePlanV1,
  readMediaUpgradeCanonicalStateV1,
  readMediaUpgradeObservationStateV1,
  UpgradeExposureIncomplete,
  UpgradeOverlapObsolete,
} from "./plan.ts";
import {
  readConsumedMediaUpgradeCanonicalProofV1,
  readConsumedMediaUpgradeProofV1,
  readMediaUpgradeCanonicalProofV1,
  readMediaUpgradeProofV1,
  recordMediaUpgradeCanonicalProofV1,
  recordMediaUpgradeProofV1,
} from "./store.ts";

type ObservationState = Awaited<
  ReturnType<typeof readMediaUpgradeObservationStateV1>
>;
type CanonicalState = Awaited<
  ReturnType<typeof readMediaUpgradeCanonicalStateV1>
>;
type Plan = Awaited<ReturnType<typeof readMediaUpgradePlanV1>>;
type UpgradeObserver = AssociationContext & { execution: PlexBindingExecution };
type HydratedInventory = Awaited<ReturnType<typeof hydrateInventory>>;

class UpgradeObservationPending extends Error {}

/** Observe all staged copies while every predecessor is still at its verified Plex Part. */
export async function verifyMediaUpgradeInPlexV1(
  context: MediaAutomationContext,
  raw: MediaUpgradeVerificationInputV1,
  execution: PlexBindingExecution,
): Promise<MediaUpgradeVerificationV1> {
  const { phase, ...input } = MediaUpgradeVerificationInputV1Schema.parse(raw);
  const budget =
    context.movieManagement?.budget ??
    context.libraryManagement?.budget ??
    new PublicationAuthorityReadBudget();
  try {
    const observer = {
      plex: context.plex,
      execution,
      freshness: plexBindingFreshness({
        observed: execution.observed,
        expiresAtMs: execution.expiresAtMs,
        guards: [execution],
      }),
    };
    assertAssociationActive(observer);
    const plan = await readMediaUpgradePlanV1(context.db, input, budget);
    if (
      phase !== "canonical" &&
      (await readConsumedMediaUpgradeProofV1(context.db, plan.scope, budget))
    )
      return { status: "verified" };
    const access = PlexAccessSchema.parse(
      await context.plexAccess(plan.sectionType),
    );
    await assertNetworkAuthority(
      context,
      observer,
      plan.scope.recoveryEpoch,
      budget,
    );
    const invocation = { input, plan, access, budget };
    if (phase === "canonical")
      await verifyCanonical(context, observer, invocation);
    else await verifyOverlap(context, observer, invocation);
    assertAssociationActive(observer);
    return { status: "verified" };
  } catch (error) {
    execution.signal.throwIfAborted();
    execution.assertActive();
    return verificationFailure(error);
  }
}

function verificationFailure(error: unknown): MediaUpgradeVerificationV1 {
  if (
    error instanceof UpgradeObservationPending ||
    error instanceof UpgradeExposureIncomplete
  )
    return { status: "waiting", reason: error.message };
  if (error instanceof UpgradeOverlapObsolete)
    return { status: "obsolete", reason: error.message };
  if (error instanceof PlexBindingProtection)
    return {
      status: error.reason === "verification_expired" ? "waiting" : "protected",
      reason: error.reason,
    };
  if (error instanceof NativeArchiveScopeProtection)
    return {
      status: "protected",
      reason: "publication_authority_budget_exceeded",
    };
  throw error;
}

async function assertNetworkAuthority(
  context: MediaAutomationContext,
  observer: AssociationContext,
  epoch: number,
  budget: PublicationAuthorityReadBudget,
) {
  if (!(await context.gates.acquisition()))
    throw new UpgradeOverlapObsolete("acquisition_disabled");
  const runtime = await runtimeAuthority(context.db, budget);
  if (!runtime.active || runtime.epoch !== epoch)
    throw new UpgradeOverlapObsolete("ownership_changed");
  assertAssociationActive(observer);
}

type UpgradeInvocation = {
  input: MediaUpgradeAttemptV1;
  plan: Plan;
  access: PlexAccess;
  budget: PublicationAuthorityReadBudget;
};

function proofIsCurrent(
  proof:
    { stateHash: string; expiresAtMs: number; access: PlexAccess } | undefined,
  stateHash: string,
  access: PlexAccess,
) {
  return (
    proof?.stateHash === stateHash &&
    identityHash(proof.access) === identityHash(access) &&
    proof.expiresAtMs > Date.now()
  );
}

async function verifyOverlap(
  context: MediaAutomationContext,
  observer: UpgradeObserver,
  invocation: UpgradeInvocation,
) {
  const { plan, access, budget } = invocation;
  await assertMediaUpgradeExposureActiveV1(
    context.db,
    plan.scope,
    invocation.input.operationId,
    budget,
  );
  const before = await readMediaUpgradeObservationStateV1(
    context.db,
    plan,
    access,
    budget,
  );
  const stateHash = identityHash(before);
  const previous = await readMediaUpgradeProofV1(
    context.db,
    plan.scope,
    budget,
  );
  if (proofIsCurrent(previous?.proof, stateHash, access)) return;
  const paths = before.prepared.flatMap(({ planned }) =>
    planned.predecessorPath === null
      ? [planned.candidatePath]
      : [planned.candidatePath, planned.predecessorPath],
  );
  const observation = await observeStable(
    observer,
    access,
    paths,
    (inventory) => observeReplacementParts(access, before, inventory),
  );
  await withLockedUpgradePlan(
    context,
    observer,
    invocation,
    async (tx, current) => {
      await assertMediaUpgradeExposureActiveV1(
        tx,
        current.scope,
        invocation.input.operationId,
        budget,
      );
      if (await readConsumedMediaUpgradeProofV1(tx, current.scope, budget))
        return;
      const latest = await readMediaUpgradeObservationStateV1(
        tx,
        current,
        access,
        budget,
      );
      if (identityHash(latest) !== stateHash)
        throw new UpgradeOverlapObsolete("binding_changed");
      await recordMediaUpgradeProofV1(tx, {
        ...current.scope,
        ...timing(observer),
        schemaVersion: 1,
        stateHash,
        access,
        exposure: before.exposure,
        ...observation,
      });
    },
  );
}

async function verifyCanonical(
  context: MediaAutomationContext,
  observer: UpgradeObserver,
  invocation: UpgradeInvocation,
) {
  const { plan, access, budget } = invocation;
  const before = await readMediaUpgradeCanonicalStateV1(
    context.db,
    plan,
    budget,
  );
  if (identityHash(before.access) !== identityHash(access))
    throw new PlexBindingProtection("wrong_section");
  const stateHash = identityHash(before);
  const consumed = await readConsumedMediaUpgradeCanonicalProofV1(
    context.db,
    plan.scope,
    budget,
  );
  if (consumed !== null) {
    if (consumed.proof.stateHash !== stateHash)
      throw new UpgradeOverlapObsolete("binding_changed");
    return;
  }
  const previous = await readMediaUpgradeCanonicalProofV1(
    context.db,
    plan.scope,
    budget,
  );
  if (proofIsCurrent(previous?.proof, stateHash, access)) return;
  const paths = before.prepared.flatMap(({ canonical, alias }) => [
    canonical.path,
    alias.path,
  ]);
  const observation = await observeStable(
    observer,
    access,
    paths,
    (inventory) => observeCanonicalParts(access, before, inventory),
  );
  await withLockedUpgradePlan(
    context,
    observer,
    invocation,
    async (tx, current) => {
      if (
        identityHash(
          await readMediaUpgradeCanonicalStateV1(tx, current, budget),
        ) !== stateHash
      )
        throw new UpgradeOverlapObsolete("binding_changed");
      await recordMediaUpgradeCanonicalProofV1(
        tx,
        {
          ...current.scope,
          ...timing(observer),
          schemaVersion: 1,
          stateHash,
          access,
          overlap: before.overlap,
          ...observation,
        },
        budget,
      );
    },
  );
}

async function observeStable<Entries>(
  observer: AssociationContext,
  access: PlexAccess,
  paths: string[],
  match: (inventory: HydratedInventory) => Entries,
) {
  const scope = { serverMachineId: access.serverMachineId, access: [access] };
  const sections = await readSections(observer, scope);
  await plexRead(
    observer,
    () => observer.plex.refresh(access.sectionId, observer.execution.signal),
    "wrong_section",
  );
  const wanted = new Set(paths);
  const first = await observeInventory(observer, sections, wanted, match);
  const second = await observeInventory(observer, sections, wanted, match);
  if (
    first.inventoryHash !== second.inventoryHash ||
    identityHash(first.entries) !== identityHash(second.entries)
  )
    throw new UpgradeObservationPending("metadata_changed");
  if (
    identityHash(await readSections(observer, scope)) !== identityHash(sections)
  )
    throw new PlexBindingProtection("wrong_section");
  assertAssociationActive(observer);
  return second;
}

async function observeInventory<Entries>(
  observer: AssociationContext,
  sections: VideoSection[],
  paths: ReadonlySet<string>,
  match: (inventory: HydratedInventory) => Entries,
) {
  const { inventory, inventoryHash } = await scanInventory(
    observer,
    sections,
    true,
  );
  const hydrated = await hydrateInventory(observer, inventory, paths);
  return { entries: match(hydrated), inventoryHash };
}

function observeReplacementParts(
  access: PlexAccess,
  state: ObservationState,
  inventory: HydratedInventory,
) {
  return state.prepared.map((entry) => {
    const matched = matchReplacementParts({
      ...entry,
      access,
      inventory,
    });
    if (matched.status === "protected")
      throw new PlexBindingProtection(matched.reason);
    if (matched.status === "missing") {
      if (matched.role === "candidate")
        throw new UpgradeObservationPending("upgrade_candidate_not_seen");
      throw new PlexBindingProtection("binding_changed");
    }
    return {
      ...entry.planned,
      members: matched.members.map((member) => {
        const before = entry.members.find(
          ({ target }) =>
            plexScopeKey(target.scope) === plexScopeKey(member.scope),
        );
        if (before === undefined)
          throw new Error("Upgrade observation added a foreign member");
        return { ...member, predecessorBinding: before.binding };
      }),
    };
  });
}

function observeCanonicalParts(
  access: PlexAccess,
  state: CanonicalState,
  inventory: HydratedInventory,
) {
  return state.prepared.map((entry) => {
    const matched = matchCanonicalReplacementParts({
      ...entry,
      access,
      inventory,
    });
    if (matched.status === "protected")
      throw new PlexBindingProtection(matched.reason);
    if (matched.status === "missing")
      throw new UpgradeObservationPending("upgrade_canonical_not_seen");
    return {
      entryOperationId: entry.entryOperationId,
      assetId: entry.assetId,
      canonicalPath: entry.canonical.path,
      aliasPath: entry.alias.path,
      members: matched.members,
    };
  });
}

async function hydrateInventory(
  observer: AssociationContext,
  inventory: InventoryItem[],
  paths: ReadonlySet<string>,
) {
  const cache = new Map<string, PlexItem>();
  const complete = [];
  for (const row of inventory) {
    if (
      !row.projection.media.some((version) =>
        version.parts.some((part) => paths.has(part.file)),
      )
    ) {
      complete.push({ ...row, hierarchy: null });
      continue;
    }
    const item = await readMetadata(observer, row.item.ratingKey, cache);
    if (
      identityHash(projectMovieEditionItem(item)) !==
      identityHash(row.projection)
    )
      throw new UpgradeObservationPending("metadata_changed");
    complete.push({
      section: row.section,
      item,
      hierarchy:
        item.type === "episode"
          ? await readHierarchy(observer, item, cache)
          : null,
    });
  }
  return complete;
}

async function withLockedUpgradePlan(
  context: MediaAutomationContext,
  observer: UpgradeObserver,
  { input, plan, access, budget }: UpgradeInvocation,
  body: (tx: Prisma.TransactionClient, current: Plan) => Promise<void>,
) {
  const { scope, sectionType } = plan;
  if (
    identityHash(await context.plexAccess(sectionType)) !== identityHash(access)
  )
    throw new PlexBindingProtection("wrong_section");
  await serializable(context.db, async (tx) => {
    assertAssociationActive(observer);
    const prior = await readMediaUpgradePlanV1(tx, input, budget);
    if (input.kind === "movie") await lockMovieCommand(tx, input.scope);
    else
      await lockAcquisitionMedia(
        tx,
        prior.scopes.map(({ mediaId }) => mediaId),
      );
    if (
      !(await context.gates.acquisition()) ||
      !(await lockRuntimeAuthority(tx, scope.recoveryEpoch, budget))
    )
      throw new UpgradeOverlapObsolete("ownership_changed");
    const current = await readMediaUpgradePlanV1(tx, input, budget);
    if (identityHash(current.scope) !== identityHash(scope))
      throw new UpgradeOverlapObsolete("scope_changed");
    await body(tx, current);
    assertAssociationActive(observer);
  });
}

function timing(observer: UpgradeObserver) {
  assertAssociationActive(observer);
  const verifiedAtMs = Date.now();
  if (verifiedAtMs >= observer.freshness.expiresAtMs)
    throw new PlexBindingProtection("verification_expired");
  return {
    observedAtMs: observer.execution.observed.wall,
    verifiedAtMs,
    expiresAtMs: observer.freshness.expiresAtMs,
  };
}
