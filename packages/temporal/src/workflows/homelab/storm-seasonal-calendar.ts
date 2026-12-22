import { defineSearchAttributeKey } from "@temporalio/common";
import {
  ApplicationFailure,
  log,
  proxyActivities,
  workflowInfo,
} from "@temporalio/workflow";
import type { StormForumActivities } from "@shepherdjerred/storm-forum/contracts";
import type { StormSeasonalBroadcastActivities } from "#activities/homelab/storm-seasonal-broadcast.ts";
import type { StormSeasonalAnnouncementActivities } from "#activities/infra/storm-seasonal-announcements.ts";
import {
  STORM_SEASONAL_SCHEDULE_ID,
  type SeasonalAnnouncement,
} from "#shared/storm-seasonal-calendar.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const ScheduledBy = defineSearchAttributeKey(
  "TemporalScheduledById",
  "KEYWORD",
);
const ScheduledAt = defineSearchAttributeKey(
  "TemporalScheduledStartTime",
  "DATETIME",
);

const { planStormSeasonalAnnouncements, prepareStormSeasonalAnnouncements } =
  proxyActivities<StormSeasonalAnnouncementActivities>({
    taskQueue: TASK_QUEUES.INFRA,
    startToCloseTimeout: "30 seconds",
    scheduleToCloseTimeout: "2 minutes",
  });

const { publishStormSeasonalDiscord } =
  proxyActivities<StormSeasonalAnnouncementActivities>({
    taskQueue: TASK_QUEUES.INFRA,
    startToCloseTimeout: "20 seconds",
    scheduleToCloseTimeout: "2 minutes",
    retry: { initialInterval: "5 seconds", maximumInterval: "20 seconds" },
  });

const { publishForumAnnouncement } = proxyActivities<StormForumActivities>({
  taskQueue: TASK_QUEUES.STORM_FORUM_PROD,
  startToCloseTimeout: "2 minutes",
  scheduleToCloseTimeout: "10 minutes",
  retry: { initialInterval: "20 seconds", maximumInterval: "1 minute" },
});

const { broadcastStormSeasonal } =
  proxyActivities<StormSeasonalBroadcastActivities>({
    taskQueue: TASK_QUEUES.MINING_RESET,
    startToCloseTimeout: "1 minute",
    scheduleToCloseTimeout: "5 minutes",
    // RCON may already have broadcast if a receipt was lost. Surface the
    // failed delivery to the operator instead of sending a duplicate.
    retry: { maximumAttempts: 1 },
  });

async function publish(announcement: SeasonalAnnouncement) {
  const { eventId, year, kind, forum } = announcement;
  const [forumPost] = await Promise.allSettled([
    forum === null
      ? Promise.resolve(null)
      : publishForumAnnouncement({
          key: `seasonal-${eventId.replaceAll("_", "-")}-${String(year)}`,
          node: "news",
          authorId: 1,
          title: forum.title,
          message: forum.body,
        }),
  ]);
  const forumUrl =
    forumPost.status === "fulfilled" && forumPost.value !== null
      ? forumPost.value.url
      : undefined;
  const [discord, inGame] = await Promise.allSettled([
    publishStormSeasonalDiscord(
      forumUrl === undefined ? announcement : { ...announcement, forumUrl },
    ),
    broadcastStormSeasonal({ eventId, kind }),
  ]);
  log.info("Storm seasonal announcement delivery", {
    eventId,
    year,
    kind,
    discord: discord.status === "fulfilled" ? discord.value : "failed",
    inGame: inGame.status === "fulfilled" ? inGame.value : "failed",
    forum: forumPost.status === "fulfilled" ? forumPost.value : "failed",
  });
  return [discord, inGame, forumPost].some(
    ({ status }) => status === "rejected",
  );
}

export async function stormSeasonalCalendar(input: { dryRun?: string } = {}) {
  if (input.dryRun !== undefined) {
    const announcements = await planStormSeasonalAnnouncements(input.dryRun);
    return { status: "dry-run" as const, day: input.dryRun, announcements };
  }
  const { typedSearchAttributes } = workflowInfo();
  const scheduledAt = typedSearchAttributes.get(ScheduledAt);
  if (
    scheduledAt === undefined ||
    typedSearchAttributes.get(ScheduledBy) !== STORM_SEASONAL_SCHEDULE_ID
  ) {
    throw ApplicationFailure.nonRetryable(
      "Only the production seasonal schedule can publish; provide dryRun for a preview",
    );
  }
  const plan = await prepareStormSeasonalAnnouncements(
    scheduledAt.toISOString(),
  );
  if (plan.status !== "ready") return plan;
  let failed = false;
  for (const announcement of plan.announcements) {
    if (await publish(announcement)) failed = true;
  }
  if (failed)
    throw ApplicationFailure.nonRetryable(
      "One or more seasonal destinations failed; inspect the delivery receipts",
    );
  return {
    status: "complete" as const,
    day: plan.day,
    occurrences: plan.announcements.length,
  };
}
