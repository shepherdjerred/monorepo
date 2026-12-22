import type { Transaction } from "#automation/files/types.ts";
import { FileGuardError } from "#automation/files/types.ts";
import {
  assertNoPendingSeriesPackPublicationV1,
  SeriesPackPublicationProtection,
} from "#infrastructure/acquisition-identity/series-pack/publication/fence.ts";

/** Ordinary effects guard against pending series-pack publication transitions. */
export async function assertPublicationUnfenced(
  tx: Transaction,
  mediaIds: readonly string[],
  assetIds: readonly string[] = [],
  seriesPackPublicationAttemptId?: string,
): Promise<void> {
  try {
    await assertNoPendingSeriesPackPublicationV1(tx, {
      mediaIds,
      assetIds,
      seriesPackPublicationAttemptId,
    });
  } catch (error) {
    if (error instanceof SeriesPackPublicationProtection)
      throw new FileGuardError(error.code);
    throw error;
  }
}
