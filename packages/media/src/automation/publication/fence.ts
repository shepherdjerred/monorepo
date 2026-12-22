import {
  lockRuntimeAuthority,
  recordsAuthorized,
} from "#infrastructure/runtime/authority.ts";
import type { Prisma } from "#generated/prisma/client.ts";

export async function assertPublicationCommitAuthority(
  tx: Prisma.TransactionClient,
  input: { epoch: number; mediaIds: string[]; assetIds: string[] },
) {
  if (
    !(await lockRuntimeAuthority(tx, input.epoch)) ||
    !(await recordsAuthorized(tx, input))
  )
    throw new Error("Publication ownership authority changed");
  await tx.$queryRaw`SELECT id FROM "MediaRuntimeState" WHERE id = 'singleton' FOR SHARE`;
  const currentRuntime = await tx.mediaRuntimeState.findUniqueOrThrow({
    where: { id: "singleton" },
  });
  if (
    currentRuntime.mode !== "active" ||
    currentRuntime.recoveryEpoch !== input.epoch
  )
    throw new Error("Publication recovery epoch changed");
}
