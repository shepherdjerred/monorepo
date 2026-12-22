import { Prisma } from "#generated/prisma/client.ts";
import { lockEffectiveRequests } from "#infrastructure/request-claims.ts";
import { assertRuntime, lockMedia } from "#automation/files/guards.ts";
import type { RemovalEntry, Transaction } from "#automation/files/types.ts";

/** Full manifest closure precedes every row that can authorize a physical effect. */
export async function lockRemovalAuthority(
  tx: Transaction,
  input: {
    plan: readonly RemovalEntry[];
    epoch: number;
  },
) {
  const mediaIds = [
    ...new Set(input.plan.flatMap((entry) => entry.mediaIds)),
  ].sort();
  const assetIds = [
    ...new Set(input.plan.map((entry) => entry.assetId)),
  ].sort();
  await lockMedia(tx, mediaIds);
  await lockEffectiveRequests(tx, mediaIds);
  await assertRuntime(tx, input.epoch);
  await tx.$queryRaw(
    Prisma.sql`SELECT id FROM "LibraryAsset" WHERE id IN (${Prisma.join(assetIds)}) ORDER BY id FOR UPDATE`,
  );
  await tx.$queryRaw(
    Prisma.sql`SELECT "assetId","mediaId" FROM "AssetCoverage" WHERE "assetId" IN (${Prisma.join(assetIds)}) ORDER BY "assetId","mediaId" FOR UPDATE`,
  );
  await tx.$queryRaw(
    Prisma.sql`SELECT id FROM "SubtitleAsset" WHERE "assetId" IN (${Prisma.join(assetIds)}) ORDER BY id FOR UPDATE`,
  );
  await tx.$queryRaw(
    Prisma.sql`SELECT "mediaId" FROM "WatchObservationFence" WHERE "mediaId" IN (${Prisma.join(mediaIds)}) AND edition='default' ORDER BY "mediaId" FOR UPDATE`,
  );
}
