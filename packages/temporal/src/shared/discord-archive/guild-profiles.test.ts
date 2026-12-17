import { describe, expect, it } from "vitest";
import type { z } from "zod/v4";
import stormDiscordInvites from "@shepherdjerred/the-storm/promotion/discord-invites.json" with { type: "json" };
import {
  GuildProfileSchema,
  createGuildProfileRegistry,
} from "./guild-profile-registry.ts";
import {
  GLITTER_GUILD_KEY,
  GUILD_KEYS,
  GUILD_PROFILES,
  GuildKeySchema,
  glitterGuildProfile,
  resolveGuildProfile,
} from "./guild-profiles.ts";

const valid: z.input<typeof GuildProfileSchema> = {
  key: "other",
  guildId: "1",
  applicationId: "2",
  tokenEnv: "OTHER_TOKEN",
  bucketEnv: "OTHER_BUCKET",
  denylistChannelIds: [],
  captureStructure: false,
  publishAnalytics: false,
  fullRefreshBudgetPerRun: 5,
  dailyCron: "0 5 * * *",
  firstSnapshotApproved: false,
};

describe("Discord archive guild profiles", () => {
  it("pins the Glitter profile to its existing guild, application and bucket", () => {
    expect(GLITTER_GUILD_KEY).toBe("glitter-boys");
    expect(glitterGuildProfile()).toEqual({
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
    });
  });

  it("pins the TSMC profile to The Storm's guild, Server Bridge application and structure capture", () => {
    const profile = resolveGuildProfile("tsmc");
    // One source of truth for the guild: the Storm promotion invite manifest.
    expect(profile.guildId).toBe(stormDiscordInvites.guildId);
    expect(profile).toEqual({
      key: "tsmc",
      guildId: "1043751242649829436",
      applicationId: "1119453338468089868",
      tokenEnv: "STORM_DISCORD_BOT_TOKEN",
      bucketEnv: "DISCORD_ARCHIVE_S3_BUCKET",
      denylistChannelIds: [],
      captureStructure: true,
      publishAnalytics: true,
      fullRefreshBudgetPerRun: 8,
      dailyCron: "15 5 * * *",
      firstSnapshotApproved: false,
    });
  });

  it("staggers the committed daily crons so guilds do not share a start time", () => {
    const crons = GUILD_PROFILES.map((profile) => profile.dailyCron);
    expect(new Set(crons).size).toBe(crons.length);
  });

  it("resolves every committed key and rejects an unknown one loudly", () => {
    expect(GUILD_KEYS).toEqual(GUILD_PROFILES.map((profile) => profile.key));
    for (const profile of GUILD_PROFILES) {
      expect(resolveGuildProfile(profile.key)).toBe(profile);
      const candidate: string = profile.key;
      expect(GuildKeySchema.safeParse(candidate).success).toBe(true);
    }
    expect(() => resolveGuildProfile("nope")).toThrow(/guild must be one of/);
    expect(() => resolveGuildProfile("toString")).toThrow(
      /guild must be one of/,
    );
    expect(GuildKeySchema.safeParse(undefined).success).toBe(false);
  });

  it("keeps guild IDs and application scopes distinct across committed profiles", () => {
    const guildIds = GUILD_PROFILES.map((profile) => profile.guildId);
    expect(new Set(guildIds).size).toBe(guildIds.length);
    const keys = GUILD_PROFILES.map((profile) => profile.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("rejects malformed profile fields instead of repairing them", () => {
    expect(
      GuildProfileSchema.safeParse({ ...valid, guildId: "abc" }).success,
    ).toBe(false);
    expect(
      GuildProfileSchema.safeParse({ ...valid, tokenEnv: "lowercase" }).success,
    ).toBe(false);
    expect(
      GuildProfileSchema.safeParse({ ...valid, fullRefreshBudgetPerRun: 0 })
        .success,
    ).toBe(false);
    expect(
      GuildProfileSchema.safeParse({ ...valid, extra: true }).success,
    ).toBe(false);
  });

  it("builds a registry from one entry per profile and rejects contract violations", () => {
    const registry = createGuildProfileRegistry({
      other: valid,
      another: { ...valid, key: "another", guildId: "3" },
    });
    expect(registry.keys).toEqual(["other", "another"]);
    expect(registry.resolve("another").guildId).toBe("3");
    expect(() => registry.resolve("third")).toThrow();
    expect(() => createGuildProfileRegistry({ mismatch: valid })).toThrow(
      /mismatched key/,
    );
    expect(() =>
      createGuildProfileRegistry({
        other: valid,
        another: { ...valid, key: "another" },
      }),
    ).toThrow(/declared twice/);
  });
});
