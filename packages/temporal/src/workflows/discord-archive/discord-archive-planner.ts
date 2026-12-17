import { compareSnowflakeIds } from "./discord-archive-snowflake.ts";

/**
 * A channel with this many consecutive overlap states becomes due for a full
 * history refresh, which resets its lineage depth to zero.
 */
export const MAX_OVERLAP_LINEAGE_DEPTH = 6;

export type DailyChannelAction = "backfill" | "overlap";

export type DailyChannelPlanEntry = {
  channelId: string;
  /** Baseline lineage depth, or undefined when the channel has no baseline. */
  lineageDepth: number | undefined;
};

export type DailyChannelPlan = {
  actions: ReadonlyMap<string, DailyChannelAction>;
  /** Channels with no baseline. They must backfill, budget or not. */
  newBackfillChannelIds: readonly string[];
  /** Due channels granted a full refresh this run, in refresh order. */
  refreshChannelIds: readonly string[];
  /** Due channels left on overlap this run because the budget was spent. */
  deferredChannelIds: readonly string[];
};

/**
 * Decides which channels take the expensive full-history path today.
 *
 * - A channel with no baseline has nothing to overlap, so it always
 *   backfills, even past the budget. It still consumes budget, because the
 *   budget bounds total backfill work in a run.
 * - Channels at or beyond `MAX_OVERLAP_LINEAGE_DEPTH` are due. They are
 *   granted the remaining budget, deepest lineage first and then by channel
 *   ID, so the choice is deterministic and starved channels move to the front.
 * - Every other channel, including due channels over budget, runs overlap.
 *   Their lineage keeps growing until a later run reaches them, which is why
 *   lineage depth has no upper bound in the manifests.
 */
export function planDailyChannels(
  channels: readonly DailyChannelPlanEntry[],
  fullRefreshBudgetPerRun: number,
): DailyChannelPlan {
  if (
    !Number.isInteger(fullRefreshBudgetPerRun) ||
    fullRefreshBudgetPerRun < 1
  ) {
    throw new Error("fullRefreshBudgetPerRun must be a positive integer");
  }
  const newChannels = channels
    .filter((channel) => channel.lineageDepth === undefined)
    .map((channel) => channel.channelId)
    .toSorted(compareSnowflakeIds);
  const due = channels
    .flatMap((channel) =>
      channel.lineageDepth !== undefined &&
      channel.lineageDepth >= MAX_OVERLAP_LINEAGE_DEPTH
        ? [{ channelId: channel.channelId, lineageDepth: channel.lineageDepth }]
        : [],
    )
    .toSorted(
      (left, right) =>
        right.lineageDepth - left.lineageDepth ||
        compareSnowflakeIds(left.channelId, right.channelId),
    )
    .map((channel) => channel.channelId);
  const remaining = Math.max(0, fullRefreshBudgetPerRun - newChannels.length);
  const refresh = due.slice(0, remaining);
  const deferred = due.slice(remaining);

  const actions = new Map<string, DailyChannelAction>();
  for (const channel of channels) {
    actions.set(channel.channelId, "overlap");
  }
  for (const channelId of [...newChannels, ...refresh]) {
    actions.set(channelId, "backfill");
  }
  return {
    actions,
    newBackfillChannelIds: newChannels,
    refreshChannelIds: refresh,
    deferredChannelIds: deferred,
  };
}
