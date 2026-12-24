import { Prisma } from "#generated/prisma/client.ts";

/** Caller holds selected asset rows after media locks, fencing new FK participants. */
export async function lockNativeSubtitleRows(
  tx: Prisma.TransactionClient,
  assetIds: readonly string[],
): Promise<void> {
  const ids = [...new Set(assetIds)].sort();
  if (ids.length === 0) return;
  await tx.$queryRaw(
    Prisma.sql`SELECT id FROM "SubtitleAsset" WHERE "assetId" IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`,
  );
}
