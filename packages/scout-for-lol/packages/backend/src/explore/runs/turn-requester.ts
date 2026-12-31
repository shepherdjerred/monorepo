import type { DiscordAccountId, ScoutUserId } from "@scout-for-lol/data";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import { requireDiscordIdOfAccount } from "#src/database/identity/account.ts";
import { throwIfAborted } from "#src/explore/runs/turn-cancellation.ts";

/**
 * Who a turn's owner is on Discord, which decides what the agent may read.
 * A stop that lands during the lookup must not start the agent.
 */
export async function resolveTurnRequester(
  client: ExtendedPrismaClient,
  ownerId: ScoutUserId,
  signal: AbortSignal,
): Promise<DiscordAccountId> {
  throwIfAborted(signal);
  const requesterId = await requireDiscordIdOfAccount(client, ownerId);
  throwIfAborted(signal);
  return requesterId;
}
