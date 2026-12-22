import type { Prisma } from "#generated/prisma/client.ts";

type AuthorityDatabase = Pick<Prisma.TransactionClient, "mediaRuntimeState">;

/** Automation is permitted strictly when the operator-controlled runtime mode is active. */
export async function runtimeAuthority(
  db: AuthorityDatabase,
): Promise<{ active: boolean; epoch: number }> {
  const runtime = await db.mediaRuntimeState.findUniqueOrThrow({
    where: { id: "singleton" },
  });
  if (runtime.mode !== "active" && runtime.mode !== "paused")
    throw new Error(`Invalid media runtime mode: ${runtime.mode}`);
  return {
    epoch: runtime.recoveryEpoch,
    active: runtime.mode === "active",
  };
}

/** Throw if runtime automation is currently paused. */
export async function assertActiveRuntime(
  db: AuthorityDatabase,
): Promise<{ active: true; epoch: number }> {
  const authority = await runtimeAuthority(db);
  if (!authority.active) throw new Error("Media runtime automation is paused");
  return { active: true, epoch: authority.epoch };
}

/** Caller holds media locks first; SHARE prevents runtime toggling from racing an effect. */
export async function lockRuntimeAuthority(
  tx: Prisma.TransactionClient,
  epoch: number,
): Promise<boolean> {
  await tx.$queryRaw`SELECT id FROM "MediaRuntimeState" WHERE id = 'singleton' FOR SHARE`;
  const authority = await runtimeAuthority(tx);
  return authority.active && authority.epoch === epoch;
}

/** Explicit user demand may authorize new work only while the runtime itself is active. */
export async function commandAutomationEpoch(
  tx: Prisma.TransactionClient,
): Promise<number> {
  await tx.$queryRaw`SELECT id FROM "MediaRuntimeState" WHERE id = 'singleton' FOR SHARE`;
  const authority = await runtimeAuthority(tx);
  return authority.active ? authority.epoch : -1;
}

/** Record authority is independent of mutable intent generations and runtime activation. */
export async function recordsAuthorized(
  tx: Prisma.TransactionClient,
  input: {
    epoch: number;
    mediaIds: readonly string[];
    assetIds?: readonly string[];
  },
): Promise<boolean> {
  const mediaIds = [...new Set(input.mediaIds)];
  const assetIds = [...new Set(input.assetIds)];
  const intents = await tx.mediaIntent.count({
    where: {
      mediaId: { in: mediaIds },
      edition: "default",
      editionRootId: { not: null },
      automationEpoch: input.epoch,
    },
  });
  if (intents !== mediaIds.length) return false;
  const assets = await tx.libraryAsset.count({
    where: {
      id: { in: assetIds },
      edition: "default",
      editionRootId: { not: null },
      owned: true,
      ownershipEpoch: input.epoch,
    },
  });
  return assets === assetIds.length;
}
