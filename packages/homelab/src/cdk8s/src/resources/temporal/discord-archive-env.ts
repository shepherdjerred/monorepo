import { EnvValue, type ISecret } from "cdk8s-plus-31";
import { ANALYTICS_ADMIN_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import { seaweedfsS3 } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";

/**
 * Shared Discord Archive storage: one SeaweedFS identity and endpoint for every
 * guild. Each guild's own bucket is named by its profile's `bucketEnv`
 * (`packages/temporal/src/shared/discord-archive/guild-profiles.ts`);
 * `DISCORD_ARCHIVE_S3_BUCKET` is the shared bucket that holds cross-guild
 * coordination state and any guild without its own bucket. Guild IDs,
 * application IDs and denylists are committed profile configuration, not
 * environment.
 */
function discordArchiveSharedStorageEnv(
  workerSecret: ISecret,
): Record<string, EnvValue> {
  return {
    DISCORD_ARCHIVE_S3_ENDPOINT: EnvValue.fromValue(seaweedfsS3.endpoint),
    DISCORD_ARCHIVE_S3_ACCESS_KEY_ID: EnvValue.fromSecretValue({
      secret: workerSecret,
      key: "AWS_ACCESS_KEY_ID",
    }),
    DISCORD_ARCHIVE_S3_SECRET_ACCESS_KEY: EnvValue.fromSecretValue({
      secret: workerSecret,
      key: "AWS_SECRET_ACCESS_KEY",
    }),
    DISCORD_ARCHIVE_S3_REGION: EnvValue.fromValue("us-east-1"),
  };
}

/**
 * Archive worker environment: shared storage, both buckets, and one bot token
 * per archived guild (`tokenEnv` in the guild profiles): Starlight for Glitter
 * Boys and The Storm's Server Bridge for TSMC. Guilds with `publishAnalytics`
 * post their daily stats to Analytics' internal ingest, so the worker also
 * carries the Analytics URL and its internal bearer token.
 */
export function discordArchiveEnv(
  workerSecret: ISecret,
  starlightBotSecret: ISecret,
  stormDiscordBotSecret: ISecret,
  analyticsAuthSecret: ISecret,
): Record<string, EnvValue> {
  return {
    ...discordArchiveSharedStorageEnv(workerSecret),
    ...seaweedfsS3.bucketEnv("DISCORD_ARCHIVE_S3_BUCKET", "temporal"),
    // Glitter Boys keeps its original bucket; no data migration.
    ...seaweedfsS3.bucketEnv("GLITTER_CORPUS_S3_BUCKET", "temporal"),
    GLITTER_DISCORD_TOKEN: EnvValue.fromSecretValue({
      secret: starlightBotSecret,
      key: "DISCORD_TOKEN",
    }),
    STORM_DISCORD_BOT_TOKEN: EnvValue.fromSecretValue({
      secret: stormDiscordBotSecret,
      key: "DISCORD_BOT_TOKEN",
    }),
    ANALYTICS_URL: EnvValue.fromValue(ANALYTICS_ADMIN_ENDPOINT.url),
    ANALYTICS_INTERNAL_TOKEN: EnvValue.fromSecretValue({
      secret: analyticsAuthSecret,
      key: "ANALYTICS_INTERNAL_TOKEN",
    }),
  };
}

/** Glitter context worker environment: read-only corpus access through the shared identity. */
export function glitterContextEnv(
  workerSecret: ISecret,
): Record<string, EnvValue> {
  return {
    ...discordArchiveSharedStorageEnv(workerSecret),
    ...seaweedfsS3.bucketEnv("GLITTER_CORPUS_S3_BUCKET", "temporal"),
  };
}
