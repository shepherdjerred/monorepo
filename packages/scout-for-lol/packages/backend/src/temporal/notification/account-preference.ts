import type { LeaguePuuid, QueueType } from "@scout-for-lol/data";
import {
  canonicalMatchTournamentCode,
  LeaguePuuidSchema,
  resolveQueueTypeFromGame,
} from "@scout-for-lol/data";
import type {
  MatchNotificationIntentRecord,
  NotificationIntentRecord,
} from "#src/database/durable/intent-row.ts";
import {
  unscopedPrisma,
  type UnscopedPrismaClient,
} from "#src/database/tenancy/unscoped.ts";
import { notificationOptOuts } from "#src/database/riot-accounts.ts";
import { getChannelsSubscribedToPlayers } from "#src/database/subscribed-channels.ts";
import { readReportScoreboard } from "#src/evidence/report-scoreboard.ts";
import { channelsPassingQueueFilter } from "#src/league/tasks/notification-filters.ts";
import { resolveScoutObservedMatchContext } from "#src/temporal/match/match-context.ts";
import { requireArchivedPrematchContext } from "./prematch-notification.ts";

export type MatchNotificationSubjects = {
  puuids: LeaguePuuid[];
  queueType: QueueType | undefined;
};

async function readSubjects(
  record: MatchNotificationIntentRecord,
): Promise<MatchNotificationSubjects> {
  if (record.intent.kind === "prematch") {
    const context = await requireArchivedPrematchContext(record.matchId);
    return {
      puuids: context.gameInfo.participants.flatMap((participant) =>
        participant.puuid === null
          ? []
          : [LeaguePuuidSchema.parse(participant.puuid)],
      ),
      queueType: resolveQueueTypeFromGame(
        context.gameInfo.gameQueueConfigId,
        context.gameInfo.gameMode,
        context.gameInfo.gameType,
      ),
    };
  }
  const scoreboard = await readReportScoreboard(record.matchId);
  if (scoreboard !== null) {
    return {
      puuids: scoreboard.trackedPuuids,
      queueType: resolveQueueTypeFromGame(
        scoreboard.result.queueId,
        scoreboard.result.gameMode,
        scoreboard.result.gameType,
      ),
    };
  }
  const context = await resolveScoutObservedMatchContext(record.matchId);
  return {
    puuids: [...context.observedPuuids],
    queueType: resolveQueueTypeFromGame(
      context.matchData.info.queueId,
      context.matchData.info.gameMode,
      context.matchData.info.gameType,
      canonicalMatchTournamentCode(context.matchData),
    ),
  };
}

/** Current owner preferences are read at every boundary; the report content stays intact. */
export async function matchNotificationPreferenceSuppression(
  record: NotificationIntentRecord,
  db: UnscopedPrismaClient = unscopedPrisma,
  subjects: (
    record: MatchNotificationIntentRecord,
  ) => Promise<MatchNotificationSubjects> = readSubjects,
): Promise<"recipient-preference" | undefined> {
  if (
    !("matchId" in record) ||
    (record.intent.kind !== "prematch" && record.intent.kind !== "postmatch") ||
    record.intent.target.kind !== "channel"
  )
    return undefined;
  if (
    (await db.riotAccountPreference.findFirst({
      where: { matchNotificationsEnabled: false },
      select: { puuid: true },
    })) === null
  )
    return undefined;
  const { puuids, queueType } = await subjects(record);
  const channelId = record.intent.target.channelId;
  // Scope opt-out checks strictly to PUUIDs subscribed in this channel so an
  // unrelated guild's opted-out player in the same match cannot suppress or
  // misclassify this channel's intent.
  const channelSubs = await db.subscription.findMany({
    where: {
      channelId,
      player: { accounts: { some: { puuid: { in: puuids } } } },
    },
    select: {
      player: {
        select: {
          accounts: {
            where: { puuid: { in: puuids } },
            select: { puuid: true },
          },
        },
      },
    },
  });
  const channelPuuids = [
    ...new Set(
      channelSubs.flatMap((sub) =>
        sub.player.accounts.map((account) => account.puuid),
      ),
    ),
  ];
  // When this channel still follows at least one player in the match, scope
  // opt-out checks strictly to those channel-subscribed PUUIDs so an unrelated
  // guild's opted-out player cannot affect this channel. When all matching
  // subscriptions were deleted after queueing, fall back to match subjects so
  // deleting a subscription cannot clear a standing opt-out suppression.
  const checkPuuids = channelPuuids.length > 0 ? channelPuuids : puuids;
  const optedOut = await notificationOptOuts(checkPuuids, db);
  if (optedOut.size === 0) return undefined;
  // A queued notice still needs an eligible account in this channel. Muting,
  // filtering, or deleting a subscription cannot restore an opted-out trigger.
  const eligible = channelsPassingQueueFilter(
    await getChannelsSubscribedToPlayers(checkPuuids, db),
    queueType,
  );
  return eligible.some((channel) => channel.channel === channelId)
    ? undefined
    : "recipient-preference";
}
