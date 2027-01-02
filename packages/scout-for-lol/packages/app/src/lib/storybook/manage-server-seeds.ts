import {
  ALL_PERMISSIONS,
  CompetitionIdSchema,
  PermissionErrorIdSchema,
  ReportIdSchema,
  DiscordAccountIdSchema,
  DiscordChannelIdSchema,
  type DiscordChannelId,
  DiscordGuildIdSchema,
  type Permission,
  type SubscriptionFilterSpec,
  ScoutUserIdSchema,
} from "@scout-for-lol/data";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";
import { everyPlayerOptions } from "#src/lib/query/every-player.ts";
import { everySubscriptionOptions } from "#src/lib/query/every-subscription.ts";
import {
  type StorySeed,
  storyTrpcClient,
} from "#src/lib/storybook/trpc-stub.ts";

/** A made-up server for the management stories. */
export const MANAGE_GUILD_ID = DiscordGuildIdSchema.parse("469558207670419456");
export const MATCH_REPORTS = DiscordChannelIdSchema.parse(
  "1069813984308248657",
);
export const RANKED_ONLY = DiscordChannelIdSchema.parse("1069814032311730227");
const CLASH_NIGHT = DiscordChannelIdSchema.parse("1069814077526343710");
const VIEWER = DiscordAccountIdSchema.parse("100000000000000007");

const CHANNELS = [
  { id: MATCH_REPORTS, name: "match-reports", parentId: null },
  { id: RANKED_ONLY, name: "ranked-only", parentId: null },
  { id: CLASH_NIGHT, name: "clash-night", parentId: null },
];

const NAMES = [
  "RiverQuartz",
  "Northstar",
  "TidalWren",
  "Oakheart",
  "Quillon",
  "Vesper",
  "Marrow",
  "Lumen",
  "Sable",
];

const RANKED: SubscriptionFilterSpec = {
  version: 1,
  filters: [{ type: "queue", queues: ["solo", "flex"] }],
};

export type ManageWorld = {
  serverName?: string;
  /** The busiest channel's name. */
  matchChannelName?: string;
  names?: readonly string[];
  permissions?: readonly Permission[];
  isOwner?: boolean;
  failing?: boolean;
  /** Whether custom games and the Hall of Fame are on. */
  features?: boolean;
  /** Whether anything has been changed yet; follows the players by default. */
  changes?: boolean;
};

function subscriptionItems(names: readonly string[]) {
  return names.flatMap((alias, index) => {
    const player = {
      id: index + 1,
      alias,
      discordId: index === 1 ? VIEWER : null,
      discordUser: null,
      accounts: [],
    };
    const base = {
      player,
      creatorDiscordId: VIEWER,
      creatorDiscordUser: null,
      createdTime: "2026-01-05T12:00:00.000Z",
    };
    return [
      {
        ...base,
        subscriptionId: index * 2 + 1,
        channelId: MATCH_REPORTS,
        filters: null,
        isMuted: index === names.length - 1,
      },
      ...(index % 3 === 0
        ? [
            {
              ...base,
              subscriptionId: index * 2 + 2,
              channelId: index === 6 ? CLASH_NIGHT : RANKED_ONLY,
              filters: RANKED,
              isMuted: false,
            },
          ]
        : []),
    ];
  });
}

function inDays(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString();
}

function seedSide(
  { names, changes }: { names: readonly string[]; changes: boolean },
  trpc: Parameters<StorySeed>[0],
  client: Parameters<StorySeed>[1],
) {
  const guildId = MANAGE_GUILD_ID;
  const empty = names.length === 0;
  client.setQueryData(
    everyPlayerOptions({
      client: storyTrpcClient,
      pathKey: trpc.player.listPlayers.pathKey(),
      guildId,
    }).queryKey,
    names.map((alias, index) => ({
      id: index + 1,
      alias,
      discordId: index === 1 ? VIEWER : null,
      discordUser: null,
      updatedTime: "2026-01-05T12:00:00.000Z",
      accountCount: 1,
      subscriptionCount: 1,
      channelIds: [MATCH_REPORTS],
    })),
  );
  const competitions = empty
    ? []
    : [
        competition({
          id: 1,
          title: "January climb",
          channelId: MATCH_REPORTS,
          startsInDays: -3,
          endsInDays: 9,
        }),
        competition({
          id: 2,
          title: "Most Ahri wins",
          channelId: RANKED_ONLY,
          startsInDays: 3,
          endsInDays: 20,
        }),
      ];
  for (const limit of [3, 100]) {
    client.setQueryData(
      trpc.competition.list.queryOptions({
        guildId,
        activeOnly: true,
        limit,
      }).queryKey,
      { items: competitions, nextCursor: null },
    );
  }
  client.setQueryData(
    trpc.report.list.queryOptions({ guildId }).queryKey,
    empty
      ? []
      : [
          report(1, "Who should queue together?", MATCH_REPORTS, true),
          report(2, "This week's climbers", MATCH_REPORTS, true),
          report(3, "Most played champions", CLASH_NIGHT, false),
        ],
  );
  const member = (index: number, role: "admin" | "custom") => ({
    discordUserId: `10000000000000010${index.toString()}`,
    username: names[index] ?? "RiverQuartz",
    avatar: null,
    permissions: ALL_PERMISSIONS.slice(0, 4),
    role,
    grantedBy: VIEWER,
    grantedAt: inDays(-4),
  });
  client.setQueryData(
    trpc.roles.list.queryOptions({ guildId }).queryKey,
    empty ? [] : [member(0, "admin"), member(3, "custom")],
  );
  const actor = "100000000000000100";
  const change = (id: number, action: string, alias: string) => ({
    id,
    createdAt: inDays(-id),
    actorDiscordId: actor,
    action,
    targetChannelId: null,
    targetPlayerId: null,
    targetAccountId: null,
    payload: { alias },
  });
  client.setQueryData(
    trpc.subscription.listAuditLog.queryOptions({ guildId, limit: 3 }).queryKey,
    {
      items: changes
        ? [
            change(1, "SUBSCRIPTION_ADD", "Sable"),
            change(2, "SUBSCRIPTION_REMOVE", "Oakheart"),
          ]
        : [],
      nextCursor: null,
    },
  );
  client.setQueryData(
    trpc.discord.resolveUsers.queryOptions({ ids: changes ? [actor] : [] })
      .queryKey,
    {
      [actor]: {
        id: actor,
        username: "riverquartz",
        displayName: names[0] ?? "RiverQuartz",
        avatar: null,
      },
    },
  );
}

/** Seeds everything the server's management pages ask for. */
export function manageWorld(world: ManageWorld = {}): StorySeed {
  const names = world.names ?? NAMES;
  const items = subscriptionItems(names);
  return (trpc, client) => {
    const guildId = MANAGE_GUILD_ID;
    client.setQueryData(trpc.auth.sessionState.queryOptions().queryKey, {
      user: {
        id: ScoutUserIdSchema.parse("u_0000000000000000000000000000004b"),
        discordId: VIEWER,
        username: names[1] ?? "Northstar",
        avatar: null,
        createdAt: "2026-01-05T12:00:00.000Z",
        analyticsUserId: "story",
      },
    });
    client.setQueryData(trpc.guild.listManageable.queryOptions().queryKey, [
      {
        id: guildId,
        name: world.serverName ?? "Rift Study Group",
        icon: null,
        isOwner: world.isOwner ?? true,
        isDiscordAdmin: world.isOwner ?? true,
        customsHistoryAvailable: world.features ?? false,
        hallOfFameEnabled: world.features ?? false,
        permissions: [...(world.permissions ?? ALL_PERMISSIONS)],
      },
    ]);
    client.setQueryData(
      trpc.guild.listChannels.queryOptions({ guildId }).queryKey,
      CHANNELS.map((channel) =>
        channel.id === MATCH_REPORTS && world.matchChannelName !== undefined
          ? { ...channel, name: world.matchChannelName }
          : channel,
      ),
    );
    client.setQueryData(
      everySubscriptionOptions({
        client: storyTrpcClient,
        pathKey: trpc.subscription.list.pathKey(),
        guildId,
      }).queryKey,
      items,
    );
    client.setQueryData(
      trpc.subscription.list.queryOptions({ guildId, limit: 100 }).queryKey,
      { items, nextCursor: null },
    );
    client.setQueryData(
      trpc.subscription.permissionErrors.queryOptions({ guildId }).queryKey,
      world.failing === true
        ? [
            {
              id: PermissionErrorIdSchema.parse(1),
              channelId: CLASH_NIGHT,
              errorType: "permission",
              errorReason: null,
              consecutiveErrorCount: 3,
              firstOccurrence: "2026-01-05T12:00:00.000Z",
              lastOccurrence: "2026-01-06T12:00:00.000Z",
            },
          ]
        : [],
    );
    seedSide(
      { names, changes: world.changes ?? names.length > 0 },
      trpc,
      client,
    );
  };
}

function competition(input: {
  id: number;
  title: string;
  channelId: DiscordChannelId;
  startsInDays: number;
  endsInDays: number;
}): RouterOutputs["competition"]["list"]["items"][number] {
  const { id, title, channelId, startsInDays, endsInDays } = input;
  const created = "2026-01-05T12:00:00.000Z";
  return {
    id: CompetitionIdSchema.parse(id),
    serverId: MANAGE_GUILD_ID,
    ownerId: VIEWER,
    creatorDiscordId: VIEWER,
    title,
    description: "",
    channelId,
    isCancelled: false,
    visibility: "OPEN",
    maxParticipants: 50,
    criteria: { type: "MOST_GAMES_PLAYED", queues: ["solo"] },
    gameVariant: "MODERN",
    analysisTimezone: "UTC",
    scheduleTimezone: "UTC",
    startDate: inDays(startsInDays),
    endDate: inDays(endsInDays),
    seasonId: null,
    startProcessedAt: null,
    endProcessedAt: null,
    startNotifiedAt: null,
    endNotifiedAt: null,
    startNotificationMessageId: null,
    endNotificationMessageId: null,
    scheduledUpdatesEnabled: false,
    updateCronExpression: null,
    nextScheduledUpdateAt: null,
    lastScheduledUpdateAt: null,
    createdTime: created,
    updatedTime: created,
    status: startsInDays > 0 ? "DRAFT" : "ACTIVE",
    participantCount: startsInDays > 0 ? 5 : 9,
  };
}

function report(
  id: number,
  title: string,
  channelId: DiscordChannelId,
  isEnabled: boolean,
): RouterOutputs["report"]["list"][number] {
  const created = "2026-01-05T12:00:00.000Z";
  return {
    id: ReportIdSchema.parse(id),
    serverId: MANAGE_GUILD_ID,
    ownerId: VIEWER,
    channelId,
    title,
    description: null,
    queryText: "",
    isEnabled,
    isSystemManaged: false,
    systemSource: null,
    sourceCompetitionId: null,
    cronExpression: "0 0 * * 1",
    scheduleTimezone: "UTC",
    nextScheduledRunAt: null,
    lastScheduledRunAt: null,
    lastScheduledLocalDate: null,
    lastRunStatus: null,
    lastRunError: null,
    createdTime: created,
    updatedTime: created,
    revision: 1,
  };
}
