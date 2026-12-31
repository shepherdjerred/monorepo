import type { RankHeld } from "#src/dares/lifecycle/dare-activation-evaluation.ts";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import { getLatestRankAfterAndAtOrBefore } from "#src/league/model/rank-history.ts";
import { platformRouteOf } from "#src/durable/match/match-identity.ts";
import { serverRankResets } from "@scout-for-lol/data/rank-resets/next-rank-reset.ts";
import {
  isMasterOrAbove,
  LeaguePuuidSchema,
  platformRouteToRegion,
  type DareContract,
} from "@scout-for-lol/data";

/**
 * What an LP gain is judged on: like a climb, the last rank before a reset
 * closed the player's server, so nothing played on the new ladder can undo it.
 * A reset of only Master and above stops just the players who were there.
 */
async function rankAtFirstReset(input: {
  latest: RankHeld;
  activatedAt: Date;
  end: Date;
  rankBy: (moment: Date) => Promise<RankHeld>;
}): Promise<RankHeld> {
  const { latest, activatedAt, end, rankBy } = input;
  if (latest.region === undefined) return latest;
  for (const reset of serverRankResets(latest.region, activatedAt, end)) {
    const before = await rankBy(reset.from);
    if (reset.whose === "everyone" || isMasterOrAbove(before.rank.tier)) {
      return before;
    }
  }
  return latest;
}

/**
 * Where each target of a rank Dare stands by `end`: their latest rank from a
 * game since it activated, or the rank they started from. A gain stops at a
 * reset; reaching a rank does not.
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
    const start = { rank: snapshot.baseline, at: activatedAt };
    const rankBy = async (moment: Date): Promise<RankHeld> => {
      const recorded = await getLatestRankAfterAndAtOrBefore(
        LeaguePuuidSchema.parse(snapshot.sourcePuuid),
        contract.activation.queue,
        { afterTimestamp: activatedAt.getTime(), timestamp: moment.getTime() },
        prismaClient,
      );
      return recorded === undefined
        ? start
        : {
            rank: recorded.rank,
            at: recorded.at,
            region: platformRouteToRegion(platformRouteOf(recorded.matchId)),
          };
    };
    const latest = await rankBy(end);
    ranks.set(
      snapshot.targetKey,
      contract.activation.goal.kind === "gain"
        ? await rankAtFirstReset({ latest, activatedAt, end, rankBy })
        : latest,
    );
  }
  return ranks;
}
