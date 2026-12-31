import {
  exploreModelPickerEnabled,
  exploreSpendPolicy,
} from "#src/config/dynamic.ts";
import type { ExploreRateLimitIdentity } from "#src/explore/rate-limit.ts";
import { exploreSpendingStatus } from "#src/explore/spending/ledger.ts";
import { durableExploreQuotaStatus } from "#src/temporal/durable-quota.ts";

/**
 * What an Explore user may still spend, for a caller already admitted by
 * `assertExploreViewer`. The web procedure and the desktop route both answer
 * from this, so the two surfaces never disagree about a remaining quota.
 */
export async function exploreStatusFor(identity: ExploreRateLimitIdentity) {
  const status = await durableExploreQuotaStatus(identity);
  return {
    modelPickerEnabled: modelPickerEnabledFor(identity),
    spending: await exploreSpendingStatus(
      identity.userId,
      identity.pool,
      exploreSpendPolicy(identity.pool),
    ),
    quota: status.quota,
  };
}

/** People who share no server always get the one model they can afford. */
export function modelPickerEnabledFor(
  identity: Pick<ExploreRateLimitIdentity, "pool">,
): boolean {
  return identity.pool === "server" && exploreModelPickerEnabled();
}
