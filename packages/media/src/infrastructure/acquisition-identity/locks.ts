import type { Prisma } from "#generated/prisma/client.ts";
import { lockDefaultMedia } from "#infrastructure/runtime/default-edition.ts";

/** Acquire canonical roots first, then affected non-root rows. Call before claims/runtime/identity locks. */
export async function lockAcquisitionMedia(
  tx: Prisma.TransactionClient,
  mediaIds: readonly string[],
): Promise<void> {
  await lockDefaultMedia(
    tx,
    mediaIds,
    "Canonical media ancestry needs reconciliation",
  );
}
