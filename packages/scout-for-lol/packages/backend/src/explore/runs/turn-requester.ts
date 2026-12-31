import type { ExtendedPrismaClient } from "#src/database/index.ts";
import {
  discordIdOfAccount,
  requireDiscordIdOfAccount,
} from "#src/database/identity/account.ts";
import type { ExploreAgentParams } from "#src/explore/analysis/agent-types.ts";
import type { ExploreRateLimitIdentity } from "#src/explore/rate-limit.ts";
import { throwIfAborted } from "#src/explore/runs/turn-cancellation.ts";
import { readOwnedRiotAccounts } from "#src/lib/viewer/scope.ts";

/**
 * Who a turn's owner is, which decides what the agent may read. Read when the
 * turn runs rather than when it was asked, so an account unlinked meanwhile is
 * not read. A stop that lands during the lookup must not start the agent.
 */
export async function resolveTurnRequester(
  client: ExtendedPrismaClient,
  identity: ExploreRateLimitIdentity,
  signal: AbortSignal,
): Promise<
  Pick<ExploreAgentParams, "requesterId" | "ownAccounts" | "subject">
> {
  throwIfAborted(signal);
  if (identity.pool === "server") {
    const requesterId = await requireDiscordIdOfAccount(
      client,
      identity.userId,
    );
    throwIfAborted(signal);
    return {
      requesterId,
      ownAccounts: [],
      subject: { kind: "discord_user", id: requesterId },
    };
  }
  const [requesterId, ownAccounts] = await Promise.all([
    discordIdOfAccount(client, identity.userId),
    readOwnedRiotAccounts(identity.userId, client),
  ]);
  throwIfAborted(signal);
  return {
    requesterId,
    ownAccounts,
    subject:
      requesterId === null
        ? { kind: "scout_user", id: identity.userId }
        : { kind: "discord_user", id: requesterId },
  };
}
