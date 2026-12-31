import { rankedClosedUntil } from "@scout-for-lol/data/rank-resets/next-rank-reset.ts";
import type {
  DareActivation,
  DareTargetBinding,
  DiscordGuildId,
} from "@scout-for-lol/data";
import type { UnscopedPrismaClient } from "#src/database/tenancy/unscoped.ts";

const ACTIVATION_TIMEOUT_MS = 24 * 60 * 60 * 1000;

type DareTargets = {
  serverId: DiscordGuildId;
  targets: readonly DareTargetBinding[];
};

/** The frozen accounts of each target, with the server each plays on. */
export async function targetAccountsOf(
  dare: DareTargets,
  prismaClient: UnscopedPrismaClient,
) {
  return await prismaClient.account.findMany({
    where: {
      serverId: dare.serverId,
      playerId: { in: dare.targets.map((target) => target.playerId) },
      puuid: {
        in: dare.targets.flatMap((target) =>
          target.accounts.map((account) => account.puuid),
        ),
      },
    },
    select: { playerId: true, puuid: true, region: true },
  });
}

/**
 * When a Dare's activation gives up: a day after it was asked for. A rank Dare
 * asked for during Riot's yearly reset gets its day from when ranked is open on
 * every target's server. The servers change over one after another, so a Dare
 * across several of them can wait longer than a day for that.
 */
export async function activationDeadline(
  dare: DareTargets & { requestedAt: Date; activation: DareActivation },
  prismaClient: UnscopedPrismaClient,
): Promise<Date> {
  let from = dare.requestedAt;
  if (dare.activation.kind === "rank") {
    const accounts = await targetAccountsOf(dare, prismaClient);
    const closedUntil = (at: Date) =>
      accounts
        .map(({ region }) => rankedClosedUntil(region, at))
        .find((until) => until !== null);
    let until = closedUntil(from);
    while (until !== undefined) {
      from = until;
      until = closedUntil(from);
    }
  }
  return new Date(from.getTime() + ACTIVATION_TIMEOUT_MS);
}
