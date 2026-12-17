import { z } from "zod/v4";
import {
  createGuildProfileRegistry,
  type GuildProfileSchema,
} from "#shared/discord-archive/guild-profile-registry.ts";

/**
 * Test-only stand-in for `#shared/discord-archive/guild-profiles.ts`, swapped
 * into a workflow bundle with a webpack alias. It declares two guilds, the
 * second with a one-channel full-refresh budget, structure capture and
 * analytics publishing, so a workflow test can prove that guild keys, workflow
 * IDs, budgets, structure capture and stats publishing never cross between
 * profiles.
 */
const definitions = {
  "glitter-boys": {
    key: "glitter-boys",
    guildId: "208425771172102144",
    applicationId: "716834761418735638",
    tokenEnv: "GLITTER_DISCORD_TOKEN",
    bucketEnv: "GLITTER_CORPUS_S3_BUCKET",
    denylistChannelIds: [],
    captureStructure: false,
    publishAnalytics: false,
    fullRefreshBudgetPerRun: 10_000,
    dailyCron: "15 4 * * *",
    firstSnapshotApproved: true,
  },
  "second-guild": {
    key: "second-guild",
    guildId: "900000000000000001",
    applicationId: "900000000000000002",
    tokenEnv: "SECOND_DISCORD_TOKEN",
    bucketEnv: "SECOND_ARCHIVE_S3_BUCKET",
    denylistChannelIds: [],
    captureStructure: true,
    publishAnalytics: true,
    fullRefreshBudgetPerRun: 1,
    dailyCron: "45 4 * * *",
    firstSnapshotApproved: true,
  },
} as const satisfies Record<string, z.input<typeof GuildProfileSchema>>;

const registry = createGuildProfileRegistry(definitions);

type GuildKey = keyof typeof definitions;

export const GuildKeySchema = z.custom<GuildKey>(
  (value) => typeof value === "string" && registry.keys.includes(value),
);

export function resolveGuildProfile(key: string) {
  return registry.resolve(key);
}
