import type { DiscordGuildId } from "@scout-for-lol/domain/identity/discord.ts";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { DiscordGuildIdSchema } from "@scout-for-lol/data";
import type { AccountUser } from "#src/lib/account-user.ts";
import { assertPlayerViewer } from "#src/consumer/viewer/player-viewer.ts";
import { requireViewerGuilds, viewerGuilds } from "#src/lib/viewer/scope.ts";
import { prisma } from "#src/database/index.ts";
import {
  fetchGuildAccountCounts,
  fetchGuildMatchRows,
} from "#src/reports/duckdb/community/community-lake.ts";
import { fetchMatchSupport } from "#src/reports/duckdb/community/match-support.ts";
import { balanceGuildTeams } from "#src/trpc/router/consumer/community-balancer.ts";
import {
  buildCommunityInsights,
  COMMUNITY_PLAYER_SELECT,
} from "#src/trpc/router/consumer/community-insights.ts";
import { squadChemistry } from "#src/trpc/router/consumer/squad-chemistry.ts";
import { getGuildServerPage } from "#src/trpc/router/consumer/server/server-page.ts";
import { STANDARD_COMMUNITY_QUEUES } from "#src/reports/lanes/standard-rift.ts";
import { listLivePrematchGames } from "#src/temporal/prematch/prematch-reads.ts";
import { discordProcedure, router, webProcedure } from "#src/trpc/trpc.ts";

const GuildInput = z.object({ guildId: DiscordGuildIdSchema });
const CommunityFilters = GuildInput.extend({
  windowDays: z
    .union([z.literal(30), z.literal(90), z.literal("all")])
    .default(90),
  queuePreset: z.enum(["standard", "all", "arena"]).default("standard"),
});

const STANDARD_QUEUES = STANDARD_COMMUNITY_QUEUES;

async function authorizedGuild(user: AccountUser, guildId: DiscordGuildId) {
  const guilds = requireViewerGuilds(await assertPlayerViewer(user));
  const guild = guilds.find((candidate) => candidate.id === guildId);
  if (guild === undefined)
    throw new TRPCError({ code: "NOT_FOUND", message: "Guild was not found" });
  return guild;
}

async function loadInsights(input: z.infer<typeof CommunityFilters>) {
  const players = await prisma.player.findMany({
    where: { serverId: input.guildId },
    select: COMMUNITY_PLAYER_SELECT,
  });
  const puuids = [
    ...new Set(
      players.flatMap((player) =>
        player.accounts.map((account) => account.puuid),
      ),
    ),
  ];
  const afterMs =
    input.windowDays === "all"
      ? undefined
      : Date.now() - input.windowDays * 86_400_000;
  const queues =
    input.queuePreset === "standard"
      ? STANDARD_QUEUES
      : input.queuePreset === "arena"
        ? ["arena"]
        : undefined;
  const [rows, allTimeAccounts] = await Promise.all([
    fetchGuildMatchRows({
      puuids,
      ...(afterMs === undefined ? {} : { afterMs }),
      ...(queues === undefined ? {} : { queues }),
    }),
    fetchGuildAccountCounts({ puuids }),
  ]);
  return {
    players: players.map((player) => ({ id: player.id, alias: player.alias })),
    insights: buildCommunityInsights({
      players,
      rows,
      allTimeAccounts,
      standardOnly: input.queuePreset === "standard",
    }),
  };
}

export const consumerGuildRouter = router({
  list: webProcedure.query(async ({ ctx }) => {
    const viewer = await assertPlayerViewer(ctx.user);
    if (viewer.servers.state === "unavailable") throw viewer.servers.error;
    return viewerGuilds(viewer).map((guild) => ({
      id: guild.id,
      name: guild.name,
      icon: guild.icon,
    }));
  }),

  overview: discordProcedure
    .input(CommunityFilters)
    .query(async ({ ctx, input }) => {
      const guild = await authorizedGuild(ctx.user, input.guildId);
      return {
        guild: { id: guild.id, name: guild.name, icon: guild.icon },
        ...(await loadInsights(input)),
      };
    }),

  server: discordProcedure.input(GuildInput).query(async ({ ctx, input }) => {
    const guild = await authorizedGuild(ctx.user, input.guildId);
    return await getGuildServerPage({
      guild: { id: guild.id, name: guild.name },
      viewerDiscordId: ctx.user.discordId,
      nowMs: Date.now(),
    });
  }),

  balance: discordProcedure
    .input(
      CommunityFilters.extend({
        playerIds: z.array(z.number().int().positive()).length(10),
        priority: z.enum(["roles", "strength"]).default("roles"),
      }),
    )
    .query(async ({ ctx, input }) => {
      await authorizedGuild(ctx.user, input.guildId);
      if (new Set(input.playerIds).size !== 10) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Choose ten unique guild players",
        });
      }
      const { players, insights } = await loadInsights({
        guildId: input.guildId,
        windowDays: input.windowDays,
        queuePreset: "standard",
      });
      if (
        input.playerIds.some(
          (id) => !players.some((player) => player.id === id),
        )
      ) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "A selected guild player was not found",
        });
      }
      const forms = insights.forms.filter((form) =>
        input.playerIds.includes(form.playerId),
      );
      return balanceGuildTeams(forms, input.priority);
    }),

  squad: discordProcedure
    .input(
      CommunityFilters.extend({
        playerIds: z.array(z.number().int().positive()).min(2).max(5),
      }),
    )
    .query(async ({ ctx, input }) => {
      await authorizedGuild(ctx.user, input.guildId);
      if (new Set(input.playerIds).size !== input.playerIds.length) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Choose unique guild players",
        });
      }
      const players = await prisma.player.findMany({
        where: { serverId: input.guildId },
        select: COMMUNITY_PLAYER_SELECT,
      });
      if (
        input.playerIds.some(
          (id) => !players.some((player) => player.id === id),
        )
      ) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "A selected guild player was not found",
        });
      }
      const rows = await fetchGuildMatchRows({
        puuids: players.flatMap((player) =>
          player.accounts.map((account) => account.puuid),
        ),
        ...(input.windowDays === "all"
          ? {}
          : { afterMs: Date.now() - input.windowDays * 86_400_000 }),
        queues: STANDARD_QUEUES,
      });
      return squadChemistry({ players, rows, playerIds: input.playerIds });
    }),

  live: discordProcedure.input(GuildInput).query(async ({ ctx, input }) => {
    await authorizedGuild(ctx.user, input.guildId);
    const players = await prisma.player.findMany({
      where: { serverId: input.guildId },
      select: { id: true, alias: true, accounts: { select: { puuid: true } } },
    });
    const byPuuid = new Map<string, { playerId: number; alias: string }>(
      players.flatMap((player) =>
        player.accounts.map(
          (account) =>
            [
              account.puuid,
              { playerId: player.id, alias: player.alias },
            ] as const,
        ),
      ),
    );
    // The prematch captures. A game the report lake already holds is over,
    // whatever its TTL says.
    const live = await listLivePrematchGames({
      now: new Date(),
      completedMatchIds: async (matchIds) => {
        const completed = await fetchMatchSupport({ matchIds: [...matchIds] });
        return new Set(completed.map((match) => match.match_id));
      },
    });
    return live
      .flatMap((game) => {
        const guildPlayers = [
          ...new Map(
            game.participantPuuids.flatMap((puuid) => {
              const player = byPuuid.get(puuid);
              return player === undefined
                ? []
                : [[player.playerId, player] as const];
            }),
          ).values(),
        ];
        return guildPlayers.length === 0
          ? []
          : [
              {
                gameId: game.gameId,
                detectedAt: game.detectedAt,
                expiresAt: game.expiresAt,
                players: guildPlayers,
              },
            ];
      })
      .toSorted(
        (left, right) => right.detectedAt.getTime() - left.detectedAt.getTime(),
      );
  }),
});
