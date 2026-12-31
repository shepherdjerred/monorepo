/**
 * "Your competitions": every competition the signed-in person can open, across
 * servers, one state at a time. Visibility (open, invite only, server wide)
 * governs who may join, not who may look — the per-server list and detail show
 * all of them to anyone with `competitions:read`, and so does this.
 *
 * Standings are not read here: they are cached per competition in object
 * storage, so the page asks `competition.leaderboard` only for the few it
 * draws.
 */

import { z } from "zod";
import {
  DiscordGuildIdSchema,
  getCompetitionStatus,
  parseCompetition,
} from "@scout-for-lol/data";
import { prisma } from "#src/database/index.ts";
import { competitionWithSeasonInclude } from "#src/database/competition/include.ts";
import { readableGuildsWithItems } from "#src/trpc/readable-guilds.ts";
import { PAGE_INPUT } from "#src/trpc/router/mine/page-input.ts";
import { webProcedure } from "#src/trpc/trpc.ts";

const CompetitionStateSchema = z.enum(["active", "upcoming", "finished"]);

/** The date filters that match `getCompetitionStatus` for one state. */
function stateWhere(state: z.infer<typeof CompetitionStateSchema>, now: Date) {
  const dates =
    state === "active"
      ? { startDate: { lte: now }, endDate: { gt: now } }
      : state === "upcoming"
        ? { startDate: { gt: now }, endDate: { gt: now } }
        : { endDate: { lte: now } };
  return { isCancelled: false, OR: [dates, { season: { is: dates } }] };
}

export const competitionMine = webProcedure
  .input(z.object({ state: CompetitionStateSchema, ...PAGE_INPUT }))
  .query(async ({ ctx, input }) => {
    const viewerId = ctx.user.discordId;
    const where = stateWhere(input.state, new Date());
    const { guilds, partial } = await readableGuildsWithItems({
      user: ctx.user,
      resource: "competitions",
      rowsWithItems: (memberOf) =>
        prisma.competition.findMany({
          where: { ...where, serverId: { in: memberOf } },
          distinct: ["serverId"],
          select: { serverId: true },
        }),
    });
    const scoped = { ...where, serverId: { in: [...guilds.keys()] } };

    const [rows, total] = await Promise.all([
      prisma.competition.findMany({
        where: scoped,
        orderBy: [{ createdTime: "desc" }, { id: "desc" }],
        include: competitionWithSeasonInclude,
        take: input.limit + 1,
        ...(input.cursor === undefined
          ? {}
          : { cursor: { id: input.cursor }, skip: 1 }),
      }),
      prisma.competition.count({ where: scoped }),
    ]);
    const competitions = rows
      .slice(0, input.limit)
      .map((row) => parseCompetition(row));
    const ids = competitions.map((competition) => competition.id);

    const [counts, mine] = await Promise.all([
      prisma.competitionParticipant.groupBy({
        by: ["competitionId"],
        where: { competitionId: { in: ids }, status: { not: "LEFT" } },
        _count: { _all: true },
      }),
      // A null ID would match every player nobody has claimed.
      viewerId === null
        ? []
        : prisma.competitionParticipant.findMany({
            where: {
              competitionId: { in: ids },
              status: { not: "LEFT" },
              player: { discordId: viewerId },
            },
            select: { competitionId: true, playerId: true, status: true },
          }),
    ]);
    const countById = new Map(
      counts.map((row) => [row.competitionId, row._count._all]),
    );
    const mineById = new Map(mine.map((row) => [row.competitionId, row]));

    return {
      items: competitions.map((competition) => {
        const serverId = DiscordGuildIdSchema.parse(competition.serverId);
        const guild = guilds.get(serverId);
        if (guild === undefined) {
          throw new Error("Listed a competition outside the readable servers");
        }
        const own = mineById.get(competition.id);
        return {
          id: competition.id,
          serverId,
          serverName: guild.name,
          title: competition.title,
          state: getCompetitionStatus(competition),
          criteria: competition.criteria,
          startDate: competition.startDate,
          endDate: competition.endDate,
          participantCount: countById.get(competition.id) ?? 0,
          me:
            own === undefined
              ? null
              : {
                  playerId: own.playerId,
                  invited: own.status === "INVITED",
                },
        };
      }),
      nextCursor:
        rows.length > input.limit ? (competitions.at(-1)?.id ?? null) : null,
      total,
      partial,
    };
  });
