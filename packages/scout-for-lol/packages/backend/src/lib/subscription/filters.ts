import {
  QueueTypeSchema,
  SubscriptionFilterSpecSchema,
  serializeSubscriptionFilters,
  type QueueType,
  type SubscriptionFilterSpec,
} from "@scout-for-lol/data/index.ts";
import { getErrorMessage } from "#src/utils/errors.ts";
import { createLogger } from "#src/logger.ts";
import type { Db } from "#src/database/index.ts";
import { updateChannelSubscription } from "#src/lib/subscription/update-channel-subscription.ts";
import type {
  ExcludeQueuesInput,
  ExcludeQueuesResult,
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

type ExcludeSpecOutcome =
  | { kind: "update"; spec: SubscriptionFilterSpec }
  | { kind: "unchanged" }
  | { kind: "skipped" };

function computeExcludedQueueSpec(
  rawFilters: string | null,
  excludedSet: ReadonlySet<QueueType>,
  allRemainingQueues: readonly QueueType[],
): ExcludeSpecOutcome {
  if (rawFilters === null) {
    if (allRemainingQueues.length === 0) return { kind: "skipped" };
    return {
      kind: "update",
      spec: {
        version: 1,
        filters: [{ type: "queue", queues: [...allRemainingQueues] }],
      },
    };
  }
  const existing = SubscriptionFilterSpecSchema.parse(JSON.parse(rawFilters));
  const currentQueueFilter = existing.filters[0];
  if (currentQueueFilter === undefined) {
    if (allRemainingQueues.length === 0) return { kind: "skipped" };
    return {
      kind: "update",
      spec: {
        version: 1,
        filters: [{ type: "queue", queues: [...allRemainingQueues] }],
      },
    };
  }
  const remaining = currentQueueFilter.queues.filter(
    (queue) => !excludedSet.has(queue),
  );
  if (remaining.length === currentQueueFilter.queues.length) {
    // Already restricted to queues outside excludedSet — never broaden it.
    return { kind: "unchanged" };
  }
  if (remaining.length === 0) {
    // Subscription only tracks excluded queues (e.g. ARAM-only) — skip rather
    // than writing an invalid empty allow-list.
    return { kind: "skipped" };
  }
  return {
    kind: "update",
    spec: {
      version: 1,
      filters: [{ type: "queue", queues: remaining }],
    },
  };
}

/**
 * Exclude one or more queues from matching subscriptions without broadening
 * existing restrictions (e.g. a Ranked Solo-only subscription stays Ranked
 * Solo-only, and an ARAM-only subscription is skipped rather than broken).
 */
export async function excludeQueuesFromChannel(
  input: ExcludeQueuesInput,
  db: Db,
): Promise<ExcludeQueuesResult> {
  const { guildId, channelId, excludedQueues } = input;
  const excludedSet = new Set<QueueType>(excludedQueues);
  const allRemainingQueues = QueueTypeSchema.options.filter(
    (queue) => !excludedSet.has(queue),
  );

  try {
    const where =
      channelId === undefined
        ? { serverId: guildId }
        : { serverId: guildId, channelId };
    const subscriptions = await db.subscription.findMany({
      where,
      select: { id: true, filters: true },
    });

    let updatedCount = 0;
    let unchangedCount = 0;
    let skippedCount = 0;
    const now = new Date();

    for (const sub of subscriptions) {
      const outcome = computeExcludedQueueSpec(
        sub.filters,
        excludedSet,
        allRemainingQueues,
      );
      if (outcome.kind === "unchanged") {
        unchangedCount += 1;
        continue;
      }
      if (outcome.kind === "skipped") {
        skippedCount += 1;
        continue;
      }
      await db.subscription.update({
        where: { id: sub.id },
        data: {
          filters: serializeSubscriptionFilters(outcome.spec),
          updatedTime: now,
        },
      });
      updatedCount += 1;
    }

    const scopeLabel = channelId ?? `guild ${guildId}`;
    logger.info(
      `✅ Excluded queues [${excludedQueues.join(", ")}] in ${scopeLabel}: updated=${updatedCount.toString()}, unchanged=${unchangedCount.toString()}, skipped=${skippedCount.toString()}`,
    );
    return { kind: "updated", updatedCount, unchangedCount, skippedCount };
  } catch (error) {
    logger.error("❌ Error excluding queues from subscriptions:", error);
    return { kind: "internal-error", message: getErrorMessage(error) };
  }
}
