import {
  GuildKeySchema,
  type GuildKey,
} from "#shared/discord-archive/guild-profiles.ts";
import * as archiveFailures from "./discord-archive-failures.ts";

export type DiscordArchiveInventoryInput = {
  guild: GuildKey;
};

export type DiscordArchiveDailyInput = {
  guild: GuildKey;
};

export type DiscordArchivePublishStatsInput = {
  guild: GuildKey;
  snapshotId: string;
};

export type DiscordArchiveBackfillInput = {
  guild: GuildKey;
  inventoryKey: string;
  inventorySha256: string;
  seedPrefix?: string;
  maxPagesPerChannel?: number;
};

export type DiscordArchiveChannelBackfillInput = {
  guild: GuildKey;
  snapshotId: string;
  channelId: string;
  verifiedAt: string;
  seedPrefix?: string;
  retainedBaselineManifestKey?: string;
  maxPages: number;
};

export type DiscordArchiveChannelOverlapInput = {
  guild: GuildKey;
  snapshotId: string;
  channelId: string;
  verifiedAt: string;
  baselineManifestKey: string;
  baselineNewestMessageId: string | null;
  overlapCutoff: string;
  maxPages: number;
};

/** Workflow input is operator- and schedule-supplied; reject an unknown guild as terminal. */
export function requireGuild(guild: unknown): GuildKey {
  const parsed = GuildKeySchema.safeParse(guild);
  if (!parsed.success) {
    throw archiveFailures.invalidInput(
      `unknown Discord archive guild: ${String(guild)}`,
    );
  }
  return parsed.data;
}
