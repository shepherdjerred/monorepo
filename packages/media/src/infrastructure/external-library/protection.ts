import type { Prisma } from "#generated/prisma/client.ts";
import { MediaError } from "#application/errors.ts";
import type { MovieEditionKey } from "#shared/movie-editions/registry.ts";
import { unregisteredInventoryMatch } from "./inventory-protection.ts";

/** A request never turns somebody else's current library file into an upgrade target. */
export async function externalLibraryProtected(
  tx: Prisma.TransactionClient,
  mediaIds: readonly string[],
  edition: MovieEditionKey = "default",
): Promise<boolean> {
  if (mediaIds.length === 0) return false;
  const external = await tx.assetCoverage.count({
    where: {
      mediaId: { in: [...mediaIds] },
      edition,
      current: true,
      asset: { owned: false },
    },
  });
  if (external > 0) return true;
  return unregisteredInventoryMatch(tx, mediaIds, edition);
}

/** Call under the acquisition's canonical locks, including every proposed pack member. */
export async function assertNoExternalLibrary(
  tx: Prisma.TransactionClient,
  mediaIds: readonly string[],
  edition: MovieEditionKey = "default",
): Promise<void> {
  if (await externalLibraryProtected(tx, mediaIds, edition))
    throw new MediaError(
      "external_library_protected",
      "This title has an externally managed library file",
      409,
    );
}
