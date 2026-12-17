import type { GuildProfile } from "#shared/discord-archive/guild-profile-registry.ts";

/** Endpoint and credentials shared by every guild's archive storage. */
export const DISCORD_ARCHIVE_SHARED_STORAGE_ENV = [
  "DISCORD_ARCHIVE_S3_ENDPOINT",
  "DISCORD_ARCHIVE_S3_ACCESS_KEY_ID",
  "DISCORD_ARCHIVE_S3_SECRET_ACCESS_KEY",
] as const;

/** Analytics' internal ingest, needed only by guilds that publish stats. */
export const DISCORD_ARCHIVE_ANALYTICS_ENV = [
  "ANALYTICS_URL",
  "ANALYTICS_INTERNAL_TOKEN",
] as const;

/**
 * Environment a guild's daily capture needs: the guild's token and bucket,
 * the shared storage credentials, and the shared `discord-archive` bucket
 * that holds the cross-guild rate-limit lease, plus Analytics' URL and token
 * when the profile publishes analytics. A guild whose own bucket is the shared
 * bucket (`bucketEnv`) lists it once.
 */
export function discordArchiveRequiredEnvironment(
  profile: GuildProfile,
): string[] {
  return [
    ...new Set([
      profile.tokenEnv,
      profile.bucketEnv,
      ...DISCORD_ARCHIVE_SHARED_STORAGE_ENV,
      "DISCORD_ARCHIVE_S3_BUCKET",
      ...(profile.publishAnalytics ? DISCORD_ARCHIVE_ANALYTICS_ENV : []),
    ]),
  ];
}
