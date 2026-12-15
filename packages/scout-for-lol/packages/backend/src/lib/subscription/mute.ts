import { createLogger } from "#src/logger.ts";
import type { Db } from "#src/database/index.ts";
import { updateChannelSubscription } from "#src/lib/subscription/update-channel-subscription.ts";
import type {
  SetSubscriptionMutedInput,
  SetSubscriptionMutedResult,
} from "#src/lib/subscription/types.ts";

const logger = createLogger("subscription-mute");

/**
 * Mute (or unmute) a single subscription, identified by player alias + channel
 * within a guild. Muted subscriptions are skipped by pre/post-match
 * notification dispatch but otherwise stay intact. The caller owns the
 * transaction.
 */
export async function setSubscriptionMuted(
  input: SetSubscriptionMutedInput,
  db: Db,
): Promise<SetSubscriptionMutedResult> {
  const { guildId, channelId, alias, isMuted } = input;
  return updateChannelSubscription(db, {
    guildId,
    channelId,
    alias,
    data: { isMuted },
    onUpdated: () => {
      logger.info(
        `✅ ${isMuted ? "Muted" : "Unmuted"} "${alias}" in ${channelId}`,
      );
    },
    onError: (error) => {
      logger.error("❌ Error setting subscription mute state:", error);
    },
  });
}
