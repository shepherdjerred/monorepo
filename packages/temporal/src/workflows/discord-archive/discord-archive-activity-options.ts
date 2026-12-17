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
  retry: discordArchiveActivityRetry,
} as const;

export const discordArchiveFinalizerActivityOptions = {
  ...discordArchiveActivityOptions,
  heartbeatTimeout: "60 seconds",
} as const;
