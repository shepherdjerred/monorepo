import { z } from "zod/v4";

/**
 * Profile schema and registry builder. The committed profiles live in
 * `guild-profiles.ts`; this module holds no guild data so tests can build
 * other registries from the same validation.
 */

const SnowflakeSchema = z.string().regex(/^\d+$/);
const EnvironmentNameSchema = z.string().regex(/^[A-Z][A-Z0-9_]*$/);

export const GuildProfileSchema = z
  .object({
    /**
     * Short stable name. It is the `guild` metric label, the schedule and
     * workflow-ID suffix, and the persisted `guildSlug`.
     */
    key: z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/),
    guildId: SnowflakeSchema,
    /**
     * Discord application that owns the bot token. Verified against
     * `/oauth2/applications/@me` at runtime and used to key the per
     * application REST rate-limit lease.
     */
    applicationId: SnowflakeSchema,
    tokenEnv: EnvironmentNameSchema,
    bucketEnv: EnvironmentNameSchema,
    denylistChannelIds: z.array(SnowflakeSchema),
    /**
     * Capture daily guild structure (guild, roles, channels, emojis, stickers
     * and the full member list). Requires the bot application's Server Members
     * privileged intent; the inventory fails loudly without it.
     */
    captureStructure: z.boolean(),
    /** Publish daily statistics to analytics. Unused until the analytics change. */
    publishAnalytics: z.boolean(),
    /**
     * Maximum channels that take the full-history refresh path in one daily
     * run. Channels with no baseline always backfill and consume this budget
     * first; see `planDailyChannels`.
     */
    fullRefreshBudgetPerRun: z.number().int().positive(),
    /**
     * Five-field cron for the daily capture schedule, evaluated in
     * America/Los_Angeles. Stagger guilds: they share one worker slot.
     */
    dailyCron: z.string().regex(/^\S+ \S+ \S+ \S+ \S+$/),
    /**
     * Whether an operator already approved this guild's first complete
     * snapshot. A new guild starts `false`: its daily schedule registers
     * paused until the first backfill is verified, then the profile flips to
     * `true` so a schedule recreation never pauses an approved capture.
     */
    firstSnapshotApproved: z.boolean(),
  })
  .strict();
export type GuildProfile = z.infer<typeof GuildProfileSchema>;

export type GuildProfileRegistry = {
  readonly keys: readonly string[];
  readonly profiles: readonly GuildProfile[];
  readonly resolve: (key: string) => GuildProfile;
};

/**
 * Validates a profile record and derives the ordered profile list and the
 * resolver from it. Exported so tests can build a multi-guild registry;
 * production code uses the committed registry below.
 */
export function createGuildProfileRegistry(
  definitions: Readonly<Record<string, z.input<typeof GuildProfileSchema>>>,
): GuildProfileRegistry {
  const byKey = new Map<string, GuildProfile>();
  const guildIds = new Set<string>();
  for (const [recordKey, definition] of Object.entries(definitions)) {
    const profile = GuildProfileSchema.parse(definition);
    if (profile.key !== recordKey) {
      throw new Error(
        `guild profile ${recordKey} declares mismatched key ${profile.key}`,
      );
    }
    if (guildIds.has(profile.guildId)) {
      throw new Error(`guild ID ${profile.guildId} is declared twice`);
    }
    guildIds.add(profile.guildId);
    byKey.set(recordKey, profile);
  }
  const keys = [...byKey.keys()];
  return {
    keys,
    profiles: [...byKey.values()],
    resolve: (key) => {
      const profile = byKey.get(key);
      if (profile === undefined) {
        throw new Error(`guild must be one of: ${keys.join(", ")}`);
      }
      return profile;
    },
  };
}
