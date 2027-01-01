import {
  subscriptionFilterQueues,
  type CreationIntentPayload,
  type DiscordGuildId,
} from "@scout-for-lol/data";
import { prisma } from "#src/database/index.ts";

/** Who a prepared competition would enroll, by the names Scout tracks. */
export type PreparedEntrants = {
  names: string[];
  /** Prepared, but no longer a tracked player in that server. */
  missing: number;
};

/**
 * Names for the players stored on a prepared competition, in stored order.
 *
 * `guildId` is the intent's own server, and is in the WHERE: the ids were
 * written by the model, so one from another server must count as missing
 * rather than be named. Call it only once the reader may see the intent.
 */
export async function loadPreparedEntrants(
  guildId: DiscordGuildId,
  payload: CreationIntentPayload,
): Promise<PreparedEntrants> {
  if (payload.kind !== "competition") return { names: [], missing: 0 };
  const ids = [...new Set(payload.initialPlayerIds)];
  if (ids.length === 0) return { names: [], missing: 0 };
  const players = await prisma.player.findMany({
    where: { serverId: guildId, id: { in: ids } },
    select: { id: true, alias: true },
  });
  const aliasById = new Map(players.map((row) => [row.id, row.alias]));
  const names = ids.flatMap((id) => aliasById.get(id) ?? []);
  return { names, missing: ids.length - names.length };
}

/**
 * What a prepared creation would do, for the card its owner confirms.
 *
 * Read only, and separate from the editable fields: these come straight off
 * the stored intent and cannot be changed on the card. Internal identifiers
 * (PUUIDs, player and Discord IDs) and query text stay on the server.
 */
export function creationIntentFacts(
  payload: CreationIntentPayload,
  entrants: PreparedEntrants,
) {
  switch (payload.kind) {
    case "report":
    case "report_update":
      return {
        kind: payload.kind,
        description: payload.description ?? null,
        isEnabled: payload.isEnabled ?? null,
        changesQuery:
          payload.kind === "report_update" && payload.queryText !== undefined,
      };
    case "subscription":
      return {
        kind: payload.kind,
        alias: payload.alias,
        riotId: `${payload.riotId.game_name}#${payload.riotId.tag_line}`,
        region: payload.region,
        joinsExistingPlayer: payload.joinExistingPlayer ?? null,
        queues: subscriptionFilterQueues(payload.filters),
      };
    case "subscription_update":
      return {
        kind: payload.kind,
        aliases: payload.aliases,
        fromChannelId: payload.fromChannelId ?? null,
        /** Null leaves the queues as they are; empty means every queue. */
        queues:
          payload.filters === undefined
            ? null
            : subscriptionFilterQueues(payload.filters),
      };
    case "competition":
      return {
        kind: payload.kind,
        description: payload.description,
        criteria: payload.criteria,
        gameVariant: payload.gameVariant,
        dates:
          payload.dates.type === "SEASON"
            ? payload.dates
            : {
                type: payload.dates.type,
                startDate: payload.dates.startDate.toISOString(),
                endDate: payload.dates.endDate.toISOString(),
              },
        timezone: payload.analysisTimezone,
        visibility: payload.visibility,
        players: entrants,
        maxParticipants: payload.maxParticipants,
        standings: payload.scheduledUpdates.enabled
          ? {
              cronExpression: payload.scheduledUpdates.cronExpression,
              timezone: payload.scheduledUpdates.timezone,
            }
          : null,
      };
  }
}
