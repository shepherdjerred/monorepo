import { defineConfig } from "@shepherdjerred/config";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import { flagValueSchema } from "@shepherdjerred/feature-flags/flag-value-schemas.ts";
import { z } from "zod/v4";
import { promotionFlagSource } from "./promotion.ts";

const RedditOutreachSettingsSchema = flagValueSchema(
  "the-storm-reddit-outreach-settings",
);
export type RedditOutreachSettings = z.output<
  typeof RedditOutreachSettingsSchema
>;

export const DEFAULT_REDDIT_OUTREACH_SETTINGS: RedditOutreachSettings = {
  subreddits: [
    "MinecraftServer",
    "MinecraftSMPs",
    "MinecraftServers",
    "mcservers",
    "Minecraft_Realms",
    "smp",
  ],
  maxPostAgeHours: 24,
  maxPostsPerSweep: 1500,
  maxListingPagesPerSweep: 12,
  maxThreadReadsPerSweep: 20,
  maxRedditNavigationsPerSweep: 60,
  maxRepliesPerSweep: 10,
  maxRepliesPerDay: 25,
};

export function validateRedditOutreachSubreddits(subreddits: unknown) {
  return RedditOutreachSettingsSchema.parse({
    ...DEFAULT_REDDIT_OUTREACH_SETTINGS,
    subreddits,
  }).subreddits;
}

/** Re-evaluated for each sweep and immediately before submitting a reply. */
export async function redditOutreachConfig(
  createSource: typeof createFlagConfigSource = createFlagConfigSource,
) {
  const flags = promotionFlagSource(
    "the-storm-reddit-outreach-prod",
    "the-storm-reddit-outreach-settings",
    createSource,
  );
  const resolver = defineConfig({
    definition: {
      enabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: true,
        names: { flag: "the-storm-reddit-outreach-enabled" },
      },
      settings: {
        schema: RedditOutreachSettingsSchema,
        sources: ["flag", "default"],
        default: JSON.stringify(DEFAULT_REDDIT_OUTREACH_SETTINGS),
        names: { flag: "the-storm-reddit-outreach-settings" },
      },
    } as const,
    sources: flags.sources,
    hooks: flags.hooks,
  });
  const [enabled, settings] = await Promise.all([
    resolver.get("enabled"),
    resolver.get("settings"),
  ]);
  return {
    enabled: flags.available && enabled.value,
    available: flags.available,
    ...settings.value,
    provenance: { enabled: enabled.source, settings: settings.source },
  };
}
