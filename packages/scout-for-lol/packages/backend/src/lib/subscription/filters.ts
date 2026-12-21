import { serializeSubscriptionFilters } from "@scout-for-lol/data/index.ts";
import { getErrorMessage } from "#src/utils/errors.ts";
import { createLogger } from "#src/logger.ts";
import type { Db } from "#src/database/index.ts";
import { updateChannelSubscription } from "#src/lib/subscription/update-channel-subscription.ts";
import type {
  SetChannelFiltersInput,
  SetChannelFiltersResult,
  SetSubscriptionFiltersInput,
  SetSubscriptionFiltersResult,
} from "#src/lib/subscription/types.ts";

const logger = createLogger("subscription-filters");

/**
 * Set (or clear, when `filters` is null) the notification filters for a single
 * subscription, identified by player alias + channel within a guild. The caller
 * owns the transaction.
 */
export async function setSubscriptionFilters(
  input: SetSubscriptionFiltersInput,
  db: Db,
): Promise<SetSubscriptionFiltersResult> {
  const { guildId, channelId, alias, filters } = input;
  return updateChannelSubscription(db, {
    guildId,
    channelId,
    alias,
    data: {
      filters: filters ? serializeSubscriptionFilters(filters) : null,
    },
    onUpdated: () => {
      logger.info(
        `✅ Set filters for "${alias}" in ${channelId} (${filters ? "applied" : "cleared"})`,
      );
    },
    onError: (error) => {
      logger.error("❌ Error setting subscription filters:", error);
    },
  });
}

/**
 * Bulk set (or clear) the notification filters for EVERY subscription in a
 * channel (or across the whole guild when `channelId` is omitted). Powers the
 * web bulk filter actions. The caller owns the transaction.
 */
export async function setChannelFilters(
  input: SetChannelFiltersInput,
  db: Db,
): Promise<SetChannelFiltersResult> {
  const { guildId, channelId, filters } = input;

  try {
    const serialized = filters ? serializeSubscriptionFilters(filters) : null;
    const where =
      channelId === undefined
        ? { serverId: guildId }
        : { serverId: guildId, channelId };
    const result = await db.subscription.updateMany({
      where,
      data: { filters: serialized, updatedTime: new Date() },
    });

    const scopeLabel = channelId ?? `guild ${guildId}`;
    logger.info(
      `✅ Bulk-set filters for ${result.count.toString()} subscriptions in ${scopeLabel} (${filters ? "applied" : "cleared"})`,
    );
    return { kind: "updated", count: result.count };
  } catch (error) {
    logger.error("❌ Error bulk-setting channel filters:", error);
    return { kind: "internal-error", message: getErrorMessage(error) };
  }
}
