/**
 * Committed Discord Archive guild profiles.
 *
 * Guild IDs, application IDs and denylists are configuration, not environment:
 * they live here, reviewed in Git. Environment variables carry only
 * credentials (`tokenEnv`) and the bucket bootstrap (`bucketEnv`). Adding a
 * guild is one entry in `PROFILE_DEFINITIONS` plus the matching homelab
 * environment on the archive worker; the schedule, metrics, workflow input
 * type and operator `--guild` flag all derive from this record.
 *
 * Workflow code imports this module, so it must stay pure: no I/O, no
 * environment reads, no clocks.
 */

import { z } from "zod/v4";
import stormDiscordInvites from "@shepherdjerred/the-storm/promotion/discord-invites.json" with { type: "json" };
import {
  createGuildProfileRegistry,
  type GuildProfile,
  type GuildProfileSchema,
} from "#shared/discord-archive/guild-profile-registry.ts";

const PROFILE_DEFINITIONS = {
  "glitter-boys": {
    key: "glitter-boys",
    guildId: "208425771172102144",
    // Starlight production application.
    applicationId: "716834761418735638",
    tokenEnv: "GLITTER_DISCORD_TOKEN",
    // Glitter's data stays in its original bucket; no migration.
    bucketEnv: "GLITTER_CORPUS_S3_BUCKET",
    // Inventory approval is the scope authority; there are no exclusions.
    denylistChannelIds: [],
    // Starlight's Server Members intent cannot be confirmed from the repo (the
    // bot's gateway client does not request it), so structure capture stays off
    // until an operator enables the intent and flips this.
    captureStructure: false,
    publishAnalytics: false,
    // Before this budget existed every channel at lineage depth 6 refreshed in
    // the same run. 10_000 is far above any channel and thread count Discord
    // allows in one guild's included set, so Glitter keeps exactly that
    // behaviour; a smaller guild-specific number is a deliberate later change.
    fullRefreshBudgetPerRun: 10_000,
    // 04:15 PT, after the maintenance window starts and before the other
    // data-refresh jobs.
    dailyCron: "15 4 * * *",
    // Approved and running daily since before the Discord Archive rename.
    firstSnapshotApproved: true,
  },
  tsmc: {
    key: "tsmc",
    // The Storm Minecraft Discord. The guild ID has one source of truth: the
    // promotion invite manifest the Storm site and campaigns already read.
    guildId: stormDiscordInvites.guildId,
    // "Server Bridge", the bot The Storm already runs in this guild (declared
    // in homelab/src/tofu/discord/desired-state.json as `minecraft`). Its
    // Server Members and Message Content privileged intents are enabled.
    applicationId: "1119453338468089868",
    tokenEnv: "STORM_DISCORD_BOT_TOKEN",
    bucketEnv: "DISCORD_ARCHIVE_S3_BUCKET",
    // Empty until the operator reviews the first live inventory. Add a channel
    // here (and re-run inventory) to exclude it before the first backfill.
    denylistChannelIds: [],
    captureStructure: true,
    // Consumed by the analytics projection that follows this change.
    publishAnalytics: true,
    // A full refresh re-reads one channel's whole history in both directions
    // at one request per second (100 messages per page), so a single large
    // channel can take most of an hour. Eight per run keeps a worst-case day
    // well inside the 6 hour schedule timeout and spreads the every-seventh-day
    // refresh across a week; revisit once the first inventory sizes the guild.
    fullRefreshBudgetPerRun: 8,
    // 05:15 PT, one hour after Glitter: both guilds share one worker slot.
    dailyCron: "15 5 * * *",
    // The daily schedule registers paused until the operator verifies the
    // first complete snapshot, then flips this to true.
    firstSnapshotApproved: false,
  },
} as const satisfies Record<string, z.input<typeof GuildProfileSchema>>;

export type GuildKey = keyof typeof PROFILE_DEFINITIONS;

const REGISTRY = createGuildProfileRegistry(PROFILE_DEFINITIONS);

export const GUILD_KEYS: readonly string[] = REGISTRY.keys;

export const GUILD_PROFILES: readonly GuildProfile[] = REGISTRY.profiles;

export const GuildKeySchema = z.custom<GuildKey>(
  (value) => typeof value === "string" && REGISTRY.keys.includes(value),
  { message: `guild must be one of: ${GUILD_KEYS.join(", ")}` },
);

/** Resolves a profile; an unknown key is a broken contract and throws. */
export function resolveGuildProfile(key: string): GuildProfile {
  return REGISTRY.resolve(key);
}

/** The Glitter-pinned consumers (context refresh and audit, seed import). */
export const GLITTER_GUILD_KEY: GuildKey = "glitter-boys";

export function glitterGuildProfile(): GuildProfile {
  return resolveGuildProfile(GLITTER_GUILD_KEY);
}
