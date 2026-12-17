import { proxyActivities } from "@temporalio/workflow";
import type { discordArchiveActivities } from "#activities/discord-archive/discord-archive.ts";
import type { PublishDiscordArchiveStatsResult } from "#activities/discord-archive/stats/discord-archive-stats-publish.ts";
import {
  resolveGuildProfile,
  type GuildKey,
} from "#shared/discord-archive/guild-profiles.ts";
import { discordArchiveStatsActivityOptions } from "./discord-archive-activity-options.ts";
import {
  requireGuild,
  type DiscordArchivePublishStatsInput,
} from "./discord-archive-inputs.ts";

const { publishDiscordArchiveStats } = proxyActivities<
  typeof discordArchiveActivities
>({
  ...discordArchiveStatsActivityOptions,
  taskQueue: discordArchiveStatsActivityOptions.taskQueue,
});

/**
 * Publishes a finalized snapshot's statistics for guilds whose profile sets
 * `publishAnalytics`. Guilds that do not publish run no extra activity, so
 * their command sequence is unchanged. A publish failure fails the run (the
 * snapshot itself is already finalized and stays valid) so it is visible, and
 * the next daily run or an operator republish recomputes everything.
 */
export async function publishStatsIfEnabled(
  guild: GuildKey,
  snapshotId: string,
): Promise<void> {
  if (resolveGuildProfile(guild).publishAnalytics) {
    await publishDiscordArchiveStats({ guild, snapshotId });
  }
}

/** Operator path: republish a finalized snapshot's statistics, e.g. after a first backfill. */
export async function runDiscordArchivePublishStats(
  input: DiscordArchivePublishStatsInput,
): Promise<PublishDiscordArchiveStatsResult> {
  return await publishDiscordArchiveStats({
    guild: requireGuild(input.guild),
    snapshotId: input.snapshotId,
  });
}
