import { recordsOwned } from "#infrastructure/runtime/record-ownership.ts";
import type { Prisma } from "#generated/prisma/client.ts";

export async function assertPublicationCommitAuthority(
  tx: Prisma.TransactionClient,
  input: { mediaIds: string[]; assetIds: string[] },
) {
  if (!(await recordsOwned(tx, input)))
    throw new Error("Publication ownership authority changed");
}
