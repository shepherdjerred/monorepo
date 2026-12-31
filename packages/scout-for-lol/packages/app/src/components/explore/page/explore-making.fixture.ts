import {
  ChampionIdSchema,
  DiscordChannelIdSchema,
  DiscordGuildIdSchema,
} from "@scout-for-lol/data";
import { STORY_GUILD_ID } from "#src/lib/storybook/story-fixtures.ts";
import type { StorySeed } from "#src/lib/storybook/trpc-stub.ts";

/** A competition Scout prepared, with the names its card looks up. */
export const MAKING_INTENT_ID = "55555555-5555-4555-8555-555555555555";
const MAKING_CHANNEL_ID = DiscordChannelIdSchema.parse("200000000000000001");
export const MAKING_EXPIRES_AT = new Date(
  Date.now() + 9 * 60_000,
).toISOString();
const MAKING_GUILD_ID = DiscordGuildIdSchema.parse(STORY_GUILD_ID);

export const seedMaking: StorySeed = (trpc, queryClient) => {
  queryClient.setQueryData(
    trpc.guild.listChannels.queryOptions({ guildId: MAKING_GUILD_ID }).queryKey,
    [{ id: MAKING_CHANNEL_ID, name: "standings", parentId: null }],
  );
  queryClient.setQueryData(
    trpc.explore.creationIntentStatus.queryOptions({
      intentId: MAKING_INTENT_ID,
    }).queryKey,
    {
      state: "pending",
      kind: "competition",
      guildId: MAKING_GUILD_ID,
      expiresAt: MAKING_EXPIRES_AT,
      result: null,
      editable: {
        title: "January Ahri race",
        channelId: MAKING_CHANNEL_ID,
        includeAllTrackedPlayers: false,
      },
      facts: {
        kind: "competition",
        description: "Most Ahri wins in January.",
        criteria: {
          type: "MOST_WINS_CHAMPION",
          championId: ChampionIdSchema.parse(103),
          queues: ["solo", "flex"],
        },
        gameVariant: "MODERN",
        dates: {
          type: "FIXED_DATES",
          startDate: "2027-01-01T00:00:00.000Z",
          endDate: "2027-01-31T23:59:00.000Z",
        },
        timezone: "UTC",
        visibility: "INVITE_ONLY",
        players: {
          names: [
            "RiverQuartz",
            "TidalWren",
            "Oakheart",
            "FernHollow",
            "PebbleDrift",
          ],
          missing: 0,
        },
        maxParticipants: 100,
        standings: { cronExpression: "0 9 * * 0", timezone: "UTC" },
      },
    },
  );
};
