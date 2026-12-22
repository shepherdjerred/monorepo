import { MAX_STORAGE_AUTHORITY_LIFETIME_MS } from "#integrations/legacy-observer/config.ts";
import type { Prisma } from "#generated/prisma/client.ts";
import type { PlexBindingLockScope } from "#shared/plex-binding/expected.ts";
import type { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import { recordsAuthorized } from "#infrastructure/handoff/authority.ts";
import { effectiveRequestWhere } from "#infrastructure/request-claims.ts";
import { assertLegacyClaimsResolved } from "#infrastructure/recovery/legacy-claims/protection.ts";
import { assertNativeStorageRoots } from "#infrastructure/native-recovery/storage-provenance.ts";
import { snapshotPublicationAsset } from "#infrastructure/publication-proof/snapshots.ts";
import { publicationPhysicalSnapshot } from "#infrastructure/publication-proof/projection.ts";
import { nativeJson } from "#infrastructure/native-recovery/snapshots.ts";
import { snapshotHash } from "#migration/profile-import.ts";
import {
  assertCompensationOwner,
  assertCompensationPublicationRuntime,
} from "#infrastructure/native-compensation/guards.ts";
import { NativeCompensationProtection } from "#infrastructure/native-compensation/protection.ts";

export async function assertCompensationPositiveIntentAndNoHolds(
  tx: Prisma.TransactionClient,
  mediaIds: string[],
  recoveryEpoch: number,
) {
  const intents = await tx.mediaIntent.findMany({
    where: { edition: "default", mediaId: { in: mediaIds } },
    orderBy: { mediaId: "asc" },
  });
  const claims = await tx.mediaRequest.findMany({
    where: { ...effectiveRequestWhere, mediaId: { in: mediaIds } },
    select: { mediaId: true },
  });
  if (
    intents.length !== mediaIds.length ||
    intents.some(
      (intent) =>
        intent.automationEpoch !== recoveryEpoch ||
        !intent.desiredPresence ||
        !intent.monitoring ||
        intent.intentionallyRemovedAt !== null,
    ) ||
    mediaIds.some((id) => !claims.some((claim) => claim.mediaId === id))
  )
    throw new NativeCompensationProtection(
      "compensation_all_leaves_need_current_positive_intent",
    );
  if (
    await tx.recoveryHold.count({
      where: {
        edition: "default",
        mediaId: { in: mediaIds },
        releasedAt: null,
      },
    })
  )
    throw new NativeCompensationProtection(
      "compensation_household_reconciliation_required",
    );
  return intents;
}

export async function assertCompensationStorageRootsFresh(
  tx: Prisma.TransactionClient,
  storageRoots: readonly { rootPath: string }[],
  recoveryEpoch: number,
  extraInvalid?: (now: number) => boolean,
) {
  const roots = await tx.mediaStorageAuthority.findMany({
    where: {
      rootPath: {
        in: storageRoots.map((item) => item.rootPath),
      },
    },
  });
  const now = Date.now();
  if (
    roots.length !== storageRoots.length ||
    roots.some(
      (root) =>
        root.revokedAt !== null ||
        root.recoveryEpoch !== recoveryEpoch ||
        root.observedAt.getTime() > now ||
        root.expiresAt.getTime() <= now ||
        root.expiresAt.getTime() - root.observedAt.getTime() >
          MAX_STORAGE_AUTHORITY_LIFETIME_MS,
    ) ||
    extraInvalid?.(now) === true
  )
    throw new NativeCompensationProtection(
      "compensation_publication_storage_changed",
    );
  return roots;
}

type BindingSnapshot = Parameters<typeof publicationPhysicalSnapshot>[0] & {
  id: string;
  version: number;
  checksum: string;
  coverage: readonly { mediaId: string }[];
};

export async function assertCompensationPublicationCurrentRows(
  tx: Prisma.TransactionClient,
  input: {
    row: {
      mediaIds: string[];
      recoveryEpoch: number;
      receipt: { actorId: string };
    };
    storageRoots: readonly { rootPath: string }[];
    predecessorBindings: readonly { after: BindingSnapshot }[];
    verifyStorageRoots?: boolean;
  },
  budget: PublicationAuthorityReadBudget,
) {
  const { row, storageRoots, predecessorBindings } = input;
  await assertCompensationOwner(tx, row.receipt.actorId);
  await assertCompensationPublicationRuntime(tx, row.recoveryEpoch, budget);
  const lease = await tx.legacyWriterLease.findUniqueOrThrow({
    where: { id: "singleton" },
  });
  const intents = await assertCompensationPositiveIntentAndNoHolds(
    tx,
    row.mediaIds,
    row.recoveryEpoch,
  );
  await assertLegacyClaimsResolved(tx, row.mediaIds);
  if (input.verifyStorageRoots === true)
    await assertNativeStorageRoots(tx, storageRoots, budget);
  const roots = await assertCompensationStorageRootsFresh(
    tx,
    storageRoots,
    row.recoveryEpoch,
  );
  for (const binding of predecessorBindings) {
    if (
      snapshotHash(
        nativeJson(
          publicationPhysicalSnapshot(
            await snapshotPublicationAsset(tx, binding.after.id),
          ),
        ),
      ) !== snapshotHash(nativeJson(publicationPhysicalSnapshot(binding.after)))
    )
      throw new NativeCompensationProtection(
        "compensation_publication_binding_changed",
      );
  }
  const assets = predecessorBindings.map(({ after }) => ({
    assetId: after.id,
    assetVersion: after.version,
    checksum: after.checksum,
    mediaIds: after.coverage.map((item) => item.mediaId),
  }));
  if (
    !(await recordsAuthorized(tx, {
      epoch: row.recoveryEpoch,
      mediaIds: row.mediaIds,
      assetIds: assets.map((item) => item.assetId),
    }))
  )
    throw new NativeCompensationProtection(
      "compensation_publication_record_authority_changed",
    );
  return { lease, intents, roots, assets };
}

export function assertCompensationLockScopeMatches(
  scope: PlexBindingLockScope,
  expected: {
    parent: unknown;
    mediaIds: readonly string[];
    assetIds: readonly string[];
    userIds: readonly string[];
    actorId: string;
    hash: (value: unknown) => string;
  },
): void {
  if (
    scope.expected.parents.length !== 1 ||
    expected.hash(scope.expected.parents[0]) !==
      expected.hash(expected.parent) ||
    expected.hash(scope.mediaIds) !== expected.hash(expected.mediaIds) ||
    scope.assetIds.some((id) => !expected.assetIds.includes(id)) ||
    scope.userIds.some((id) => !expected.userIds.includes(id)) ||
    !expected.userIds.includes(expected.actorId)
  )
    throw new NativeCompensationProtection("compensation_publication_changed");
}
