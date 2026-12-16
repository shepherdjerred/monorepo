import { Prisma } from "#generated/prisma/client.ts";
import { z } from "zod";
import { lockDefaultMedia } from "#infrastructure/handoff/default-edition.ts";
import { lockEffectiveRequests } from "#infrastructure/request-claims.ts";
import { lockSubtitlePolicies } from "#infrastructure/subtitle-policy.ts";
import { lockNativeSubtitleRows } from "#automation/native-subtitles/snapshot.ts";
import {
  NativePublishedScopeSchema,
  type NativePublishedScope,
} from "#shared/native-recovery/lifecycle.ts";
import { snapshotHash } from "#migration/profile-import.ts";
import { runtimeAuthority } from "#infrastructure/handoff/authority.ts";
import { buildNativeScope } from "./scope.ts";
import { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import { requirePlexExclusionDatabaseProof } from "#automation/plex-exclusion/proof.ts";
import type { NativeTerminalDescriptor } from "#shared/native-recovery/terminal.ts";
import { assertNoPublicationCompensationFence } from "#infrastructure/native-compensation/fence.ts";

export async function assertNativeExclusion(tx: Prisma.TransactionClient) {
  for (const library of ["/data/movies", "/data/tv"]) {
    await requirePlexExclusionDatabaseProof(tx, {
      library,
      control: `${library}/.media-control`,
    });
  }
}

export async function lockNativeScopeHead(
  tx: Prisma.TransactionClient,
  ids: readonly string[],
  assetIds: readonly string[],
): Promise<void> {
  await lockDefaultMedia(tx, [...ids]);
  await assertNoPublicationCompensationFence(tx, {
    mediaIds: [...ids],
    assetIds: [...assetIds],
  });
  await lockEffectiveRequests(tx, [...ids]);
  await tx.$queryRaw`SELECT id FROM "MediaRuntimeState" WHERE id = 'singleton' FOR UPDATE`;
}

export async function lockNativeScopeTail(
  tx: Prisma.TransactionClient,
  media: readonly { profile: unknown }[],
): Promise<void> {
  await lockSubtitlePolicies(tx);
  const profileIds = media.flatMap((row) =>
    row.profile === null
      ? []
      : [z.object({ id: z.uuid() }).parse(row.profile).id],
  );
  if (profileIds.length > 0)
    await tx.$queryRaw(
      Prisma.sql`SELECT id FROM "QualityProfile" WHERE id IN (${Prisma.join(profileIds)}) ORDER BY id FOR SHARE`,
    );
  await tx.$queryRaw`SELECT "rootPath" FROM "MediaStorageAuthority" ORDER BY "rootPath" FOR UPDATE`;
}

export async function lockNativeScope(
  tx: Prisma.TransactionClient,
  scope: Pick<NativePublishedScope, "media"> & {
    files: { assetId: string }[];
    terminalDependencies?: NativeTerminalDescriptor[];
  },
) {
  const ids = scope.media.map((row) => row.id);
  await lockNativeScopeHead(
    tx,
    ids,
    scope.files.map((row) => row.assetId),
  );
  const assets = [
    ...new Set([
      ...scope.files.map((row) => row.assetId),
      ...(scope.terminalDependencies ?? []).flatMap(
        (dependency) => dependency.assetIds,
      ),
    ]),
  ].sort();
  await tx.$queryRaw(
    Prisma.sql`SELECT id FROM "LibraryAsset" WHERE id IN (${Prisma.join(assets)}) ORDER BY id FOR UPDATE`,
  );
  await tx.$queryRaw(
    Prisma.sql`SELECT "assetId", "mediaId" FROM "AssetCoverage" WHERE "assetId" IN (${Prisma.join(assets)}) ORDER BY "assetId", "mediaId" FOR SHARE`,
  );
  await lockNativeSubtitleRows(tx, assets);
  const cleanupIds = (scope.terminalDependencies ?? [])
    .map((dependency) => dependency.cleanupId)
    .sort();
  if (cleanupIds.length > 0) {
    await tx.$queryRaw(
      Prisma.sql`SELECT id FROM "UpgradeCleanup" WHERE id IN (${Prisma.join(cleanupIds)}) ORDER BY id FOR SHARE`,
    );
    await tx.$queryRaw(
      Prisma.sql`SELECT id FROM "AcquisitionAttempt" WHERE "mediaIds" && ARRAY[${Prisma.join(ids)}]::text[] ORDER BY id FOR SHARE`,
    );
  }
  await lockNativeScopeTail(tx, scope.media);
}

export async function assertNativeSnapshot(
  tx: Prisma.TransactionClient,
  planId: string,
  scope: NativePublishedScope,
  budget = new PublicationAuthorityReadBudget(),
) {
  await assertNativeExclusion(tx);
  const plan = await tx.nativeRecoveryPlan.findUniqueOrThrow({
    where: { id: planId },
  });
  const runtime = await tx.mediaRuntimeState.findUniqueOrThrow({
    where: { id: "singleton" },
  });
  budget.consume(1);
  const mode = scope.request.activation === "activate" ? "observe" : "active";
  const authority = await runtimeAuthority(tx, budget);
  if (
    runtime.mode !== mode ||
    runtime.recoveryEpoch !== plan.recoveryEpoch ||
    runtime.version !== plan.runtimeVersion ||
    plan.restoreOperationId !== scope.request.restoreOperationId ||
    (mode === "observe" && runtime.ownershipConfirmed) ||
    (mode === "active" && !authority.active)
  )
    throw new Error("Native recovery runtime changed");
  if (
    snapshotHash(
      z.json().parse(NativePublishedScopeSchema.parse(plan.scope)),
    ) !== snapshotHash(z.json().parse(scope))
  )
    throw new Error("Native recovery reviewed records changed");
  const current = await buildNativeScope(
    tx,
    scope.request,
    budget,
    scope.storageRoots,
  );
  if (
    snapshotHash(z.json().parse(current)) !==
    snapshotHash(z.json().parse(scope))
  )
    throw new Error("Native recovery reviewed records changed");
  return { plan, runtime, scope: current };
}
