import { TASK_QUEUES } from "#shared/task-queues.ts";

export const discordArchiveActivityRetry = {
  maximumAttempts: 3,
  initialInterval: "10 seconds",
  backoffCoefficient: 2,
  maximumInterval: "2 minutes",
} as const;

export const discordArchiveActivityOptions = {
  taskQueue: TASK_QUEUES.DISCORD_ARCHIVE,
  startToCloseTimeout: "1 hour",
  heartbeatTimeout: "2 minutes",
  retry: discordArchiveActivityRetry,
} as const;

export const discordArchiveFinalizerActivityOptions = {
  ...discordArchiveActivityOptions,
  heartbeatTimeout: "60 seconds",
} as const;

/**
 * Stats publishing recomputes full history from the archive and posts it in
 * chunks, so it gets a longer budget than other archive activities. Progress
 * is heartbeated per channel and per posted chunk. Retries are safe: every
 * request it makes is idempotent.
 */
export const discordArchiveStatsActivityOptions = {
  taskQueue: TASK_QUEUES.DISCORD_ARCHIVE,
  startToCloseTimeout: "2 hours",
  heartbeatTimeout: "2 minutes",
  retry: {
    maximumAttempts: 4,
    initialInterval: "30 seconds",
    backoffCoefficient: 2,
    maximumInterval: "5 minutes",
  },
} as const;
