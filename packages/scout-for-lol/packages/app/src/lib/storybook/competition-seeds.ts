/** Made-up competitions for the competition pages' stories. */
import { everyPlayerOptions } from "#src/lib/query/every-player.ts";
import { everySubscriptionOptions } from "#src/lib/query/every-subscription.ts";
import {
  type StorySeed,
  storyTrpcClient,
} from "#src/lib/storybook/trpc-stub.ts";
import {
  CompetitionIdSchema,
  DiscordAccountIdSchema,
  DiscordChannelIdSchema,
  DiscordGuildIdSchema,
  P,
  ParticipantIdSchema,
  PlayerIdSchema,
  ScoutUserIdSchema,
  type Permission,
} from "@scout-for-lol/data";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";

export const GUILD_ID = DiscordGuildIdSchema.parse("1084396924348997663");
export const CHANNELS = [
  {
    id: DiscordChannelIdSchema.parse("1084396924348997666"),
    name: "match-reports",
  },
  { id: DiscordChannelIdSchema.parse("1084396924348997667"), name: "flex" },
];
const ME = DiscordAccountIdSchema.parse("100000000000000001");
const NOW = Date.now();
const DAY = 86_400_000;
const at = (days: number) => new Date(NOW + days * DAY).toISOString();

/** Inside the running competition, which started 22 days ago. */
const RESET_DAY = new Date(NOW - 10 * DAY).toLocaleDateString("en-US", {
  month: "long",
  day: "numeric",
});

export const PEOPLE = [
  { id: 1, name: "RiverQuartz", score: 104 },
  { id: 2, name: "Northstar", score: 63 },
  { id: 3, name: "TidalWren", score: 51 },
  { id: 4, name: "Oakheart", score: 42 },
  { id: 5, name: "Marrow", score: 12 },
];

export const LONG_NAME = "RiverQuartzOfTheNorthernMarshes#EUW1";
export const LONG_TITLE =
  "The January climb for everyone who still believes in Silver promotion games";

export const ORGANIZER: Permission[] = [
  P("competitions", "read"),
  P("competitions", "create"),
  P("competitions", "update"),
  P("competitions", "invite"),
  P("competitions", "cancel"),
  P("competitions", "refresh"),
  P("competitions", "schedule"),
  P("subscriptions", "read"),
  P("players", "read"),
];
export const READ_ONLY: Permission[] = [P("competitions", "read")];

type Competition = RouterOutputs["competition"]["get"];
type Listed = RouterOutputs["competition"]["list"]["items"][number];

export function competition(
  id: number,
  overrides: Partial<Listed> = {},
): Listed {
  return {
    id: CompetitionIdSchema.parse(id),
    serverId: GUILD_ID,
    ownerId: ME,
    title: "January climb",
    description: "Gain the most LP in Ranked Solo/Duo.",
    channelId: CHANNELS[0]?.id ?? DiscordChannelIdSchema.parse("1".repeat(18)),
    isCancelled: false,
    visibility: "OPEN",
    maxParticipants: 100,
    criteria: {
      type: "MOST_RANK_CLIMB",
      queues: ["solo"],
      aggregation: "MAX",
    },
    gameVariant: "MODERN",
    startDate: at(-22),
    endDate: at(9),
    seasonId: null,
    startProcessedAt: null,
    endProcessedAt: null,
    scheduledUpdatesEnabled: true,
    updateCronExpression: "0 0 * * 0",
    scheduleTimezone: "America/Los_Angeles",
    nextScheduledUpdateAt: null,
    analysisTimezone: "America/Los_Angeles",
    creatorDiscordId: ME,
    lastScheduledUpdateAt: null,
    startNotifiedAt: null,
    endNotifiedAt: null,
    startNotificationMessageId: null,
    endNotificationMessageId: null,
    createdTime: at(-23),
    updatedTime: at(-23),
    status: "ACTIVE",
    participantCount: PEOPLE.length,
    ...overrides,
  };
}

export function detail(
  item: Listed,
  names: readonly string[] = PEOPLE.map((person) => person.name),
): Competition {
  const { participantCount: _count, ...rest } = item;
  return {
    ...rest,
    participants: names.map((alias, index) => ({
      id: ParticipantIdSchema.parse(index + 1),
      playerId: PlayerIdSchema.parse(index + 1),
      alias,
      discordId: index === 1 ? ME : null,
      status: "JOINED",
      invitedBy: null,
      invitedAt: null,
      joinedAt: at(-22),
      leftAt: null,
    })),
  };
}

/** Scout already posts one player in #match-reports. */
function subscriptions() {
  return [
    {
      subscriptionId: 1,
      channelId:
        CHANNELS[0]?.id ?? DiscordChannelIdSchema.parse("1".repeat(18)),
      player: {
        id: 1,
        alias: "RiverQuartz",
        discordId: null,
        discordUser: null,
        accounts: [],
      },
      creatorDiscordId: ME,
      creatorDiscordUser: null,
      createdTime: at(-200),
      filters: null,
      isMuted: false,
    },
  ];
}

export function seedViewer(permissions: Permission[]): StorySeed {
  return (trpc, queryClient) => {
    queryClient.setQueryData(
      trpc.guild.listManageable.queryOptions().queryKey,
      [
        {
          id: GUILD_ID,
          name: "Rift Study Group",
          icon: null,
          isOwner: false,
          isDiscordAdmin: false,
          customsHistoryAvailable: true,
          hallOfFameEnabled: true,
          permissions,
        },
      ],
    );
    queryClient.setQueryData(trpc.auth.me.queryOptions().queryKey, {
      id: ScoutUserIdSchema.parse("u_0000000000000000000000000000004c"),
      discordId: ME,
      username: "northstar",
      avatar: null,
      createdAt: at(-200),
    });
    queryClient.setQueryData(
      trpc.guild.listChannels.queryOptions({ guildId: GUILD_ID }).queryKey,
      CHANNELS.map((channel) => ({ ...channel, parentId: null })),
    );
    queryClient.setQueryData(
      everySubscriptionOptions({
        client: storyTrpcClient,
        pathKey: trpc.subscription.list.pathKey(),
        guildId: GUILD_ID,
      }).queryKey,
      subscriptions(),
    );
    queryClient.setQueryData(trpc.explore.status.queryOptions().queryKey, {
      enabled: true,
      quota: [],
    });
  };
}

export function seedStandings(
  competitionId: number,
  names: readonly string[] = PEOPLE.map((person) => person.name),
  {
    resetNoteFor,
    unrecorded = [],
  }: { resetNoteFor?: string; unrecorded?: readonly string[] } = {},
): StorySeed {
  return (trpc, queryClient) => {
    const id = CompetitionIdSchema.parse(competitionId);
    queryClient.setQueryData(
      trpc.competition.leaderboard.queryOptions({
        guildId: GUILD_ID,
        competitionId: id,
      }).queryKey,
      names.length + unrecorded.length === 0
        ? null
        : {
            version: "v1",
            competitionId: id,
            calculatedAt: at(0),
            entries: names.map((playerName, index) => ({
              playerId: PlayerIdSchema.parse(index + 1),
              playerName,
              score: PEOPLE[index]?.score ?? 5,
              rank: index + 1,
              ...(playerName === resetNoteFor
                ? {
                    metadata: {
                      resetNote: `Riot reset this player's rank on ${RESET_DAY}.`,
                    },
                  }
                : {}),
            })),
            unrecorded: unrecorded.map((playerName, index) => ({
              playerId: PlayerIdSchema.parse(names.length + index + 1),
              playerName,
            })),
          },
    );
  };
}

export function seedDetail(value: Competition): StorySeed {
  return (trpc, queryClient) => {
    queryClient.setQueryData(
      trpc.competition.get.queryOptions({
        guildId: GUILD_ID,
        competitionId: CompetitionIdSchema.parse(value.id),
      }).queryKey,
      value,
    );
  };
}

export const seedPlayers: StorySeed = (trpc, queryClient) => {
  queryClient.setQueryData(
    everyPlayerOptions({
      client: storyTrpcClient,
      pathKey: trpc.player.listPlayers.pathKey(),
      guildId: GUILD_ID,
    }).queryKey,
    PEOPLE.map((person) => ({
      id: PlayerIdSchema.parse(person.id),
      alias: person.name,
      discordId: null,
      discordUser: null,
      updatedTime: at(-1),
      accountCount: 1,
      subscriptionCount: 1,
      channelIds: [],
    })),
  );
};
