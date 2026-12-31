/**
 * "Your reports": every report the signed-in person can open, across servers.
 * Switched-on reports come first. A channel is named only for someone who may
 * list that server's channels (`channels:read`), as on the report's own page.
 */

import { z } from "zod";
import {
  DiscordChannelIdSchema,
  DiscordGuildIdSchema,
  type DiscordGuildId,
} from "@scout-for-lol/data";
import { prisma } from "#src/database/index.ts";
import { DiscordUpstreamError } from "#src/lib/discord-rest.ts";
import { listPostableChannels } from "#src/lib/discord/postable-channels.ts";
import {
  readableGuildsWithItems,
  type ReadableGuilds,
} from "#src/trpc/readable-guilds.ts";
import { PAGE_INPUT } from "#src/trpc/router/mine/page-input.ts";
import { discordProcedure } from "#src/trpc/trpc.ts";

/** Channel names for the listed servers; a server Discord won't answer for has none. */
async function channelNames(
  guildIds: readonly DiscordGuildId[],
  guilds: ReadableGuilds["guilds"],
): Promise<Map<string, string>> {
  const perGuild = await Promise.all(
    guildIds
      .filter(
        (id) => guilds.get(id)?.permissions.can("channels", "read") === true,
      )
      .map(async (guildId) => {
        try {
          return await listPostableChannels(guildId);
        } catch (error) {
          if (error instanceof DiscordUpstreamError) return [];
          throw error;
        }
      }),
  );
  return new Map(perGuild.flat().map((channel) => [channel.id, channel.name]));
}

export const reportMine = discordProcedure
  .input(z.object(PAGE_INPUT))
  .query(async ({ ctx, input }) => {
    const { guilds, partial } = await readableGuildsWithItems({
      user: ctx.user,
      resource: "reports",
      rowsWithItems: (memberOf) =>
        prisma.report.findMany({
          where: { serverId: { in: memberOf } },
          distinct: ["serverId"],
          select: { serverId: true },
        }),
    });
    const scoped = { serverId: { in: [...guilds.keys()] } };

    const [rows, total, next] = await Promise.all([
      prisma.report.findMany({
        where: scoped,
        orderBy: [
          { isEnabled: "desc" },
          { createdTime: "desc" },
          { id: "desc" },
        ],
        include: { runs: { orderBy: { startedAt: "desc" }, take: 1 } },
        take: input.limit + 1,
        ...(input.cursor === undefined
          ? {}
          : { cursor: { id: input.cursor }, skip: 1 }),
      }),
      prisma.report.count({ where: scoped }),
      prisma.report.aggregate({
        where: { ...scoped, isEnabled: true },
        _min: { nextScheduledRunAt: true },
      }),
    ]);
    const page = rows.slice(0, input.limit);
    const serverIds = [
      ...new Set(page.map((row) => DiscordGuildIdSchema.parse(row.serverId))),
    ];
    const channels = await channelNames(serverIds, guilds);

    return {
      items: page.map((report) => {
        const serverId = DiscordGuildIdSchema.parse(report.serverId);
        const guild = guilds.get(serverId);
        if (guild === undefined) {
          throw new Error("Listed a report outside the readable servers");
        }
        const [lastRun] = report.runs;
        return {
          id: report.id,
          serverId,
          serverName: guild.name,
          title: report.title,
          isEnabled: report.isEnabled,
          cronExpression: report.cronExpression,
          scheduleTimezone: report.scheduleTimezone,
          nextRunAt: report.isEnabled ? report.nextScheduledRunAt : null,
          lastRun:
            lastRun === undefined
              ? null
              : { at: lastRun.startedAt, status: lastRun.status },
          channelName:
            channels.get(DiscordChannelIdSchema.parse(report.channelId)) ??
            null,
        };
      }),
      nextCursor: rows.length > input.limit ? (page.at(-1)?.id ?? null) : null,
      total,
      nextRunAt: next._min.nextScheduledRunAt,
      partial,
    };
  });
