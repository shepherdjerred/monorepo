import type { RankHeld } from "#src/dares/lifecycle/dare-activation-evaluation.ts";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import { getLatestRankAfterAndAtOrBefore } from "#src/league/model/rank-history.ts";
import { platformRouteOf } from "#src/durable/match/match-identity.ts";
import {
  LeaguePuuidSchema,
  platformRouteToRegion,
  type DareContract,
} from "@scout-for-lol/data";

/**
 * Where each target of a rank Dare stands by `end`: their latest rank from a
 * game since it activated, or the rank they started from.
 */
export async function currentDareRanks(
  contract: DareContract & {
    activation: Extract<DareContract["activation"], { kind: "rank" }>;
  },
  end: Date,
  prismaClient: ExtendedPrismaClient,
): Promise<Map<string, RankHeld>> {
  const snapshots = contract.activationSnapshot?.targets.filter(
    (target) => target.kind === "rank",
  );
  if (snapshots?.length !== contract.targets.length) {
    throw new Error("Rank Dare is missing activation snapshots.");
  }
  const activatedAt = new Date(contract.activationAt);
  const ranks = new Map<string, RankHeld>();
  for (const snapshot of snapshots) {
    const current = await getLatestRankAfterAndAtOrBefore(
      LeaguePuuidSchema.parse(snapshot.sourcePuuid),
      contract.activation.queue,
      { afterTimestamp: activatedAt.getTime(), timestamp: end.getTime() },
      prismaClient,
    );
    ranks.set(
      snapshot.targetKey,
      current === undefined
        ? { rank: snapshot.baseline, at: activatedAt }
        : {
            rank: current.rank,
            at: current.at,
            region: platformRouteToRegion(platformRouteOf(current.matchId)),
          },
    );
  }
  return ranks;
}
