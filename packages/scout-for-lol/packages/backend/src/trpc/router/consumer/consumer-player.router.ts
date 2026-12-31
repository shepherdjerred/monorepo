import type { DiscordGuildId } from "@scout-for-lol/domain/identity/discord.ts";
import { RiotMatchIdSchema } from "@scout-for-lol/domain/identity/brands.ts";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  DiscordGuildIdSchema,
  PersonRefSchema,
  PlayerIdSchema,
  PlayerProfileGameWindowSchema,
  PlayerProfileQueueSelectionSchema,
} from "@scout-for-lol/data";
import { Prisma } from "#generated/prisma/client/index.js";
import { prisma } from "#src/database/index.ts";
import {
  assertPlayerViewer,
  resolvePlayerViewer,
} from "#src/consumer/viewer/player-viewer.ts";
import {
  loadPeopleInScope,
  selfPlayer,
  type ScopedPlayer,
} from "#src/lib/viewer/people-in-scope.ts";
import {
  requireViewerGuilds,
  serversState,
  viewerGuildIds,
  viewerGuilds,
  type ViewerScope,
} from "#src/lib/viewer/scope.ts";
import type { PartialGuild } from "#src/lib/discord-rest.ts";
import { accessRefused } from "#src/trpc/access-refusal.ts";
import { getConsumerPlayerMatchHistory } from "#src/lib/player-profile/queries.ts";
import { getConsumerPlayerProfileSummary } from "#src/lib/player-profile/profile-summary.ts";
import { getConsumerCompare } from "#src/trpc/router/consumer/compare/compare.ts";
import { getConsumerRoster } from "#src/lib/player-profile/roster.ts";
import { getConsumerPlayerRankHistory } from "#src/lib/player-profile/rank-history.ts";
import { webProcedure, router } from "#src/trpc/trpc.ts";

const ConsumerPlayerInput = z.object({
  playerId: PersonRefSchema,
});

const CompareInput = z.object({
  leftPlayerId: PlayerIdSchema,
  rightPlayerId: PlayerIdSchema,
});

const ConsumerPlayerStatusInput = z
  .object({
    guildId: DiscordGuildIdSchema,
  })
  .optional();

const FilterInput = z.object({
  games: PlayerProfileGameWindowSchema.default(20),
  queues: PlayerProfileQueueSelectionSchema.optional(),
});

const MatchHistoryCursorSchema = z.object({
  gameCreationMs: z.number().int(),
  matchId: RiotMatchIdSchema,
  consumed: z.number().int().nonnegative().optional(),
});

const SearchInput = z.object({
  query: z.string().trim().min(1).max(100),
});

const LobbyInput = z.object({
  riotIds: z.string().trim().min(1).max(1000),
});

function lobbyRiotIds(value: string): string[] {
  const ids = value
    .split(/[\r\n,]+/)
    .map((id) => id.trim())
    .filter(Boolean);
  if (
    ids.length === 0 ||
    ids.length > 10 ||
    ids.some((id) => !/^[^#]{1,32}#[^#]{1,8}$/.test(id))
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Enter 1–10 Riot IDs, one Name#Tag per line.",
    });
  }
  return ids;
}

const RankedPlayerRowsSchema = z.array(
  z.object({
    id: PlayerIdSchema,
  }),
);

/**
 * Rank authorized player ids without ever loading an out-of-scope candidate
 * into application memory. Exact Riot IDs and aliases win, followed by
 * prefixes, substrings, and finally typo-tolerant trigram similarity.
 *
 * One-character queries intentionally remain substring-only. PostgreSQL
 * trigrams become useful at three characters, while preserving the original
 * API's one-character compatibility avoids surprising existing callers.
 */
async function rankedConsumerPlayerIds(input: {
  guildIds: DiscordGuildId[];
  query: string;
}): Promise<z.infer<typeof PlayerIdSchema>[]> {
  const normalizedQuery = input.query.toLowerCase();
  const fuzzyEnabled = normalizedQuery.length >= 3;
  const rows: unknown = await prisma.$queryRaw(
    Prisma.sql`
      WITH scoped_candidates AS (
        SELECT
          player."id",
          player."alias",
          lower(player."alias") AS alias_key,
          lower(COALESCE(account."riotGameName", '')) AS game_name_key,
          lower(COALESCE(account."riotTagLine", '')) AS tag_line_key,
          lower(
            COALESCE(account."riotGameName", '') || '#' ||
            COALESCE(account."riotTagLine", '')
          ) AS riot_id_key
        FROM "Player" AS player
        LEFT JOIN "Account" AS account ON account."playerId" = player."id"
        WHERE player."serverId" IN (${Prisma.join(input.guildIds)})
      ),
      ranked AS (
        SELECT
          "id",
          min("alias") AS alias,
          max(
            CASE
              WHEN alias_key = ${normalizedQuery}
                OR game_name_key = ${normalizedQuery}
                OR tag_line_key = ${normalizedQuery}
                OR riot_id_key = ${normalizedQuery}
                THEN 4
              WHEN alias_key LIKE ${`${normalizedQuery}%`}
                OR game_name_key LIKE ${`${normalizedQuery}%`}
                OR tag_line_key LIKE ${`${normalizedQuery}%`}
                OR riot_id_key LIKE ${`${normalizedQuery}%`}
                THEN 3
              WHEN alias_key LIKE ${`%${normalizedQuery}%`}
                OR game_name_key LIKE ${`%${normalizedQuery}%`}
                OR tag_line_key LIKE ${`%${normalizedQuery}%`}
                OR riot_id_key LIKE ${`%${normalizedQuery}%`}
                THEN 2
              ELSE 1
            END
          ) AS match_rank,
          max(
            GREATEST(
              similarity(alias_key, ${normalizedQuery}),
              similarity(game_name_key, ${normalizedQuery}),
              similarity(tag_line_key, ${normalizedQuery}),
              similarity(riot_id_key, ${normalizedQuery})
            )
          ) AS fuzzy_score
        FROM scoped_candidates
        WHERE
          alias_key LIKE ${`%${normalizedQuery}%`}
          OR game_name_key LIKE ${`%${normalizedQuery}%`}
          OR tag_line_key LIKE ${`%${normalizedQuery}%`}
          OR riot_id_key LIKE ${`%${normalizedQuery}%`}
          OR (
            ${fuzzyEnabled}
            AND GREATEST(
              similarity(alias_key, ${normalizedQuery}),
              similarity(game_name_key, ${normalizedQuery}),
              similarity(tag_line_key, ${normalizedQuery}),
              similarity(riot_id_key, ${normalizedQuery})
            ) >= 0.25
          )
        GROUP BY "id"
      )
      SELECT "id"
      FROM ranked
      ORDER BY match_rank DESC, fuzzy_score DESC, lower(alias) ASC, "id" ASC
      LIMIT 20
    `,
  );
  return RankedPlayerRowsSchema.parse(rows).map((row) => row.id);
}

/** The server a row is from; null for a row no server has. */
function guildOf(
  viewer: ViewerScope,
  guildId: DiscordGuildId | null,
): PartialGuild | null {
  if (guildId === null) return null;
  const guild = viewerGuilds(viewer).find(
    (candidate) => candidate.id === guildId,
  );
  if (guild === undefined) {
    throw new Error("Authorized player resolved outside its request scope");
  }
  return guild;
}

function guildDisplay(viewer: ViewerScope, guildId: DiscordGuildId | null) {
  const guild = guildOf(viewer, guildId);
  return guild === null ? null : { name: guild.name };
}

function guildProfileDisplay(
  viewer: ViewerScope,
  guildId: DiscordGuildId | null,
) {
  const guild = guildOf(viewer, guildId);
  return guild === null
    ? null
    : { id: guild.id, name: guild.name, icon: guild.icon };
}

function riotIdOf(account: ScopedPlayer["accounts"][number]): string {
  return `${account.riotGameName ?? ""}#${account.riotTagLine ?? ""}`.toLowerCase();
}

/** The person asking, when the query is part of one of their Riot IDs. */
function selfMatches(viewer: ViewerScope, query: string): ScopedPlayer[] {
  const self = selfPlayer(viewer);
  const wanted = query.toLowerCase();
  return self?.accounts.some((account) =>
    riotIdOf(account).includes(wanted),
  ) === true
    ? [self]
    : [];
}

/** Players matching a search, best first, from the viewer's servers. */
async function searchServerPlayers(
  viewer: ViewerScope,
  query: string,
): Promise<ScopedPlayer[]> {
  const rankedIds = await rankedConsumerPlayerIds({
    guildIds: viewerGuildIds(viewer),
    query,
  });
  const players = await loadPeopleInScope(viewer);
  const playersById = new Map(
    players.map((player) => [player.id, player] as const),
  );
  return rankedIds.map((playerId) => {
    const player = playersById.get(playerId);
    if (player === undefined) {
      throw new Error("Ranked consumer player disappeared during search");
    }
    return player;
  });
}

export const consumerPlayerRouter = router({
  status: webProcedure
    .input(ConsumerPlayerStatusInput)
    .query(async ({ ctx, input }) => {
      const result = await resolvePlayerViewer(ctx.user);
      if (result.kind === "unavailable") {
        throw accessRefused(
          "servers_unavailable",
          "Scout could not verify its connected servers. Try again soon.",
        );
      }
      if (result.kind === "forbidden") {
        return { state: result.reason } as const;
      }
      const guilds = viewerGuilds(result.viewer);
      return input?.guildId === undefined ||
        guilds.some((guild) => guild.id === input.guildId)
        ? ({
            state: "available",
            guildCount: guilds.length,
            servers: serversState(result.viewer),
          } as const)
        : ({ state: "feature_disabled" } as const);
    }),

  roster: webProcedure.query(async ({ ctx }) => {
    const viewer = await assertPlayerViewer(ctx.user);
    return {
      ...(await getConsumerRoster(viewer)),
      servers: serversState(viewer),
    };
  }),

  compare: webProcedure.input(CompareInput).query(async ({ ctx, input }) => {
    const viewer = await assertPlayerViewer(ctx.user);
    // Two people to compare are always two of a server's players.
    requireViewerGuilds(viewer);
    return getConsumerCompare({
      viewer,
      leftId: input.leftPlayerId,
      rightId: input.rightPlayerId,
    });
  }),

  search: webProcedure.input(SearchInput).query(async ({ ctx, input }) => {
    const viewer = await assertPlayerViewer(ctx.user);
    const players =
      viewer.audience === "server"
        ? await searchServerPlayers(viewer, input.query)
        : selfMatches(viewer, input.query);
    return {
      servers: serversState(viewer),
      results: players.map((player) => ({
        playerId: player.id,
        alias: player.alias,
        guild: guildDisplay(viewer, player.serverId),
        accounts: player.accounts.map((account) => ({
          gameName: account.riotGameName,
          tagLine: account.riotTagLine,
          region: account.region,
          lastCheckedAt: account.lastCheckedAt,
        })),
      })),
    };
  }),

  multisearch: webProcedure.input(LobbyInput).query(async ({ ctx, input }) => {
    const viewer = await assertPlayerViewer(ctx.user);
    const ids = lobbyRiotIds(input.riotIds);
    const players = await loadPeopleInScope(viewer);
    return {
      servers: serversState(viewer),
      rows: ids.map((id) => ({
        riotId: id,
        matches: players.flatMap((player) =>
          player.accounts
            .filter((account) => riotIdOf(account) === id.toLowerCase())
            .map((account) => ({
              playerId: player.id,
              alias: player.alias,
              guild: guildProfileDisplay(viewer, player.serverId),
              region: account.region,
            })),
        ),
      })),
    };
  }),

  profileSummary: webProcedure
    .input(ConsumerPlayerInput.extend(FilterInput.shape))
    .query(async ({ ctx, input }) => {
      const viewer = await assertPlayerViewer(ctx.user);
      const summary = await getConsumerPlayerProfileSummary({
        playerId: input.playerId,
        viewer,
        games: input.games,
        ...(input.queues === undefined ? {} : { queues: input.queues }),
      });
      const { guildId, ...profile } = summary;
      return { ...profile, guild: guildProfileDisplay(viewer, guildId) };
    }),

  rankHistory: webProcedure
    .input(ConsumerPlayerInput)
    .query(async ({ ctx, input }) => {
      return getConsumerPlayerRankHistory({
        playerId: input.playerId,
        viewer: await assertPlayerViewer(ctx.user),
      });
    }),

  matchHistory: webProcedure
    .input(
      ConsumerPlayerInput.extend(FilterInput.shape).extend({
        limit: z.number().int().min(1).max(50).default(20),
        cursor: MatchHistoryCursorSchema.optional(),
        championSearch: z.string().trim().max(40).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      return getConsumerPlayerMatchHistory({
        playerId: input.playerId,
        viewer: await assertPlayerViewer(ctx.user),
        limit: input.limit,
        games: input.games,
        ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
        ...(input.queues === undefined ? {} : { queues: input.queues }),
        ...(input.championSearch === undefined
          ? {}
          : { championSearch: input.championSearch }),
      });
    }),
});
