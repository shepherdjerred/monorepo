import path from "node:path";
import { prepareContentProof } from "#automation/files/content-proof.ts";
import { plannedUpgradeAlias } from "#automation/files/paths/upgrade-overlap.ts";
import {
  type FilePlanEntry,
  type Transaction,
} from "#automation/files/types.ts";
import { UPGRADE_OVERLAP_BATCH_SIZE } from "#automation/publication/upgrade-overlap/contract.ts";
import { FileOperationConflict } from "#filesystem/operations-types.ts";
import {
  OperationLocks,
  type ContentPath,
} from "#filesystem/operation-locks.ts";
import {
  exists,
  safePath,
  syncDirectory,
  verifyControlExclusion,
} from "#filesystem/operations-io.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import type { PublicationParticipant } from "#shared/publication-proof/intent.ts";
import type { PhysicalPathState } from "#shared/publication-proof/effects.ts";
import type { PublicationIOIntentRef } from "#shared/publication-proof/io.ts";
import type { PublicationContext } from "./invocation.ts";
import { observePublicationPhysicalPath } from "./participants.ts";

type Present = Extract<PhysicalPathState, { state: "present" }>;
type OutcomeEntry = {
  entryOperationId: string;
  participants: readonly PublicationParticipant[];
};
type Cleanup = Awaited<ReturnType<typeof prepareCompensatedAlias>>;

function ownedSuccessor(entry: FilePlanEntry, outcome: OutcomeEntry): Present {
  const candidates = outcome.participants.flatMap((participant) => {
    const file = participant.physical;
    return participant.assetId === entry.assetId &&
      participant.subtitleId === null &&
      participant.libraryKind === entry.libraryKind &&
      file.root === "control" &&
      file.state === "present" &&
      file.sha256 === entry.checksum &&
      file.sizeBytes === entry.sizeBytes &&
      [
        `staging/${entry.operationId}`,
        `rollback/recover-${entry.assetId}`,
        `quarantine/${entry.assetId}`,
      ].includes(file.path)
      ? [file]
      : [];
  });
  const [owner] = candidates;
  if (owner === undefined || candidates.length !== 1)
    throw new FileOperationConflict(
      "Compensated alias lacks its exact retained successor",
    );
  return owner;
}

async function prepareCompensatedAlias(
  context: PublicationContext,
  entry: FilePlanEntry,
  outcomes: readonly OutcomeEntry[],
) {
  const libraryKind = entry.libraryKind;
  const roots = context.roots[libraryKind];
  const alias = {
    libraryKind,
    root: "library" as const,
    path: plannedUpgradeAlias(entry),
  };
  const filename = await safePath(roots.library, alias.path, false);
  const outcome = outcomes.find(
    (item) => item.entryOperationId === entry.operationId,
  );
  const canonical = outcome?.participants.find(
    ({ physical }) =>
      physical.root === "library" && physical.path === entry.libraryPath,
  )?.physical;
  if (outcome === undefined || canonical === undefined)
    throw new FileOperationConflict(
      "Compensated alias has no canonical outcome",
    );
  const owner = (await exists(filename))
    ? ownedSuccessor(entry, outcome)
    : null;
  return { entry, alias, filename, owner, canonical };
}

/** Only a completed inverse can retire a temporary alias. The measured files
 * are separate from the native WAL's participants and the unlink changes none
 * of the native path entries. A retry can durably acknowledge exact absence. */
export async function retireCompensatedUpgradeAliases(
  context: PublicationContext,
  parent: PublicationIOIntentRef,
  outcomes: readonly OutcomeEntry[],
  options: {
    authorize: (
      tx: Transaction,
      context: PublicationContext,
    ) => Promise<() => void>;
    batchIndex?: number;
  },
): Promise<void> {
  const { entries } = parent.intent;
  if (!entries.some(({ entry }) => entry.upgradeOverlap !== undefined)) return;
  const selected =
    options.batchIndex === undefined
      ? entries
      : entries.slice(
          options.batchIndex * UPGRADE_OVERLAP_BATCH_SIZE,
          (options.batchIndex + 1) * UPGRADE_OVERLAP_BATCH_SIZE,
        );
  for (
    let first = 0;
    first < selected.length;
    first += UPGRADE_OVERLAP_BATCH_SIZE
  ) {
    const batch: { cleanup: Cleanup; paths: ContentPath[] }[] = [];
    for (const { entry } of selected.slice(
      first,
      first + UPGRADE_OVERLAP_BATCH_SIZE,
    )) {
      const cleanup = await prepareCompensatedAlias(context, entry, outcomes);
      const paths: ContentPath[] = [cleanup.alias];
      if (cleanup.owner !== null) paths.unshift(cleanup.owner);
      batch.push({ cleanup, paths });
    }
    const measured = await prepareContentProof(
      context,
      batch.flatMap(({ cleanup, paths }) =>
        paths.map(({ root, path: relative }) => ({
          libraryKind: cleanup.entry.libraryKind,
          root,
          path: relative,
        })),
      ),
    );
    await context.db.$transaction(
      async (tx) => {
        const assertActive = await options.authorize(tx, {
          ...context,
          ...measured,
        });
        for (const { cleanup, paths } of batch)
          await retireCompensatedAlias(measured, paths, cleanup, assertActive);
      },
      { timeout: 30_000, maxWait: 30_000 },
    );
  }
}

async function retireCompensatedAlias(
  context: Awaited<ReturnType<typeof prepareContentProof>>,
  paths: readonly ContentPath[],
  { entry, alias, filename, owner, canonical }: Cleanup,
  assertActive: () => void,
) {
  const roots = context.roots[entry.libraryKind];
  const proof = context.contentProof;
  if (proof === undefined)
    throw new Error("Compensated alias content proof missing");
  const locks = new OperationLocks(
    roots,
    (relative) => safePath(roots.control, relative, true, assertActive),
    () => verifyControlExclusion(roots, context.verifyPlexExclusion),
  );
  await locks.withContentPaths(
    paths,
    proof,
    async () => {
      const actual = await observePublicationPhysicalPath(context, alias);
      const parents =
        canonical.state === "present"
          ? canonical.identity.ancestors
          : canonical.ancestors;
      const actualParents =
        actual.state === "present"
          ? actual.identity.ancestors
          : actual.ancestors;
      if (identityHash(actualParents) !== identityHash(parents))
        throw new FileOperationConflict("Compensated alias parent changed");
      if (actual.state === "present") {
        if (
          owner === null ||
          identityHash(
            await observePublicationPhysicalPath(context, {
              libraryKind: entry.libraryKind,
              root: owner.root,
              path: owner.path,
            }),
          ) !== identityHash(owner) ||
          actual.sha256 !== owner.sha256 ||
          actual.sizeBytes !== owner.sizeBytes ||
          actual.identity.device !== owner.identity.device ||
          actual.identity.inode !== owner.identity.inode ||
          actual.identity.mtimeNs !== owner.identity.mtimeNs ||
          actual.identity.ctimeNs !== owner.identity.ctimeNs
        )
          throw new FileOperationConflict("Compensated alias inode changed");
        await proof.unlink(filename, assertActive);
      }
      await syncDirectory(path.dirname(filename), assertActive);
    },
    [entry.operationId, `recover-${entry.assetId}`],
  );
}
