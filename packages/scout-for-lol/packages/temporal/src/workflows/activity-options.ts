import {
  ActivityCancellationType,
  proxyActivities,
  type ActivityOptions,
} from "@temporalio/workflow";
import type { RetryPolicy } from "@temporalio/common";
import type {
  ScoutTemporalActivities,
  ScoutPipelineActivities,
} from "#src/activities.ts";
import {
  NOTIFICATION_DELIVERY_HEARTBEAT_TIMEOUT_MS,
  NOTIFICATION_DELIVERY_START_TO_CLOSE_MS,
} from "#src/activity-contracts.ts";
import {
  SCHEDULED_REPORT_ATTEMPT_WINDOW_MS,
  SCHEDULED_REPORT_RUN_TIMEOUT_MS,
  SCHEDULED_REPORT_START_TIMEOUT_MS,
  type ScoutStage,
} from "#src/contracts.ts";
import { scoutReportTaskQueue, scoutTaskQueues } from "#src/identifiers.ts";
import { scoutPersonalStoreTaskQueue } from "#src/personal-store-contracts.ts";

const NON_RETRYABLE_FAILURES = [
  "InvalidSavedQuery",
  "MissingDomainRecord",
  "StaleRevision",
  "DisabledReport",
  "AuthorizationFailure",
  "ProviderQuotaExhausted",
] as const;

export const BACKGROUND_ACTIVITY_RETRY_POLICY = {
  maximumAttempts: 4,
  initialInterval: "10 seconds",
  backoffCoefficient: 2,
  maximumInterval: "5 minutes",
  nonRetryableErrorTypes: [...NON_RETRYABLE_FAILURES],
} satisfies RetryPolicy;

/**
 * One queue class's budget, minus the queue it is spent on.
 *
 * A queue class gets a named object exactly when two proxies share it: the
 * general proxy (`realtimeActivities`) and the match pipeline's
 * (`realtimePipelineActivities`) both dispatch to `scout-{stage}-realtime`, so
 * "the pipeline spends its queue's budget" has to be one object rather than
 * two copies that agree today. `interactiveActivities` keeps its options
 * inline because nothing else spends that budget.
 */
type QueueActivityOptions = Omit<ActivityOptions, "taskQueue">;

export const REALTIME_ACTIVITY_OPTIONS = {
  startToCloseTimeout: "90 seconds",
  scheduleToCloseTimeout: "5 minutes",
  heartbeatTimeout: "30 seconds",
  retry: {
    maximumAttempts: 5,
    initialInterval: "2 seconds",
    backoffCoefficient: 2,
    maximumInterval: "30 seconds",
    nonRetryableErrorTypes: [...NON_RETRYABLE_FAILURES],
  },
} satisfies QueueActivityOptions;

export const BACKGROUND_ACTIVITY_OPTIONS = {
  startToCloseTimeout: "30 minutes",
  scheduleToCloseTimeout: "2 hours",
  heartbeatTimeout: "30 seconds",
  retry: BACKGROUND_ACTIVITY_RETRY_POLICY,
} satisfies QueueActivityOptions;

export const LAKE_ACTIVITY_OPTIONS = {
  startToCloseTimeout: "2 hours",
  scheduleToCloseTimeout: "6 hours",
  heartbeatTimeout: "30 seconds",
  retry: {
    maximumAttempts: 3,
    initialInterval: "30 seconds",
    backoffCoefficient: 2,
    maximumInterval: "10 minutes",
    nonRetryableErrorTypes: [...NON_RETRYABLE_FAILURES],
  },
} satisfies QueueActivityOptions;

/**
 * A crawl tick is idempotent and runs again a minute later, so a failed
 * attempt is not retried: the next scheduled tick is the retry.
 */
export const CRAWL_ACTIVITY_OPTIONS = {
  startToCloseTimeout: "10 minutes",
  scheduleToCloseTimeout: "12 minutes",
  heartbeatTimeout: "60 seconds",
  retry: {
    maximumAttempts: 1,
    nonRetryableErrorTypes: [...NON_RETRYABLE_FAILURES],
  },
} satisfies QueueActivityOptions;

export function crawlActivities(stage: ScoutStage) {
  return proxyActivities<ScoutTemporalActivities>({
    taskQueue: scoutTaskQueues(stage).crawl,
    ...CRAWL_ACTIVITY_OPTIONS,
  });
}

/**
 * A frontier prune batch deletes a few thousand rows in well under a second.
 * It is idempotent, so a transient database error is retried a few times; the
 * next scheduled run is the backstop.
 */
export const CRAWL_MAINTENANCE_ACTIVITY_OPTIONS = {
  startToCloseTimeout: "2 minutes",
  scheduleToCloseTimeout: "10 minutes",
  retry: {
    maximumAttempts: 3,
    initialInterval: "5 seconds",
    backoffCoefficient: 2,
    nonRetryableErrorTypes: [...NON_RETRYABLE_FAILURES],
  },
} satisfies QueueActivityOptions;

export function crawlMaintenanceActivities(stage: ScoutStage) {
  return proxyActivities<ScoutTemporalActivities>({
    taskQueue: scoutTaskQueues(stage).crawl,
    ...CRAWL_MAINTENANCE_ACTIVITY_OPTIONS,
  });
}

export function realtimeActivities(stage: ScoutStage) {
  return proxyActivities<ScoutTemporalActivities>({
    taskQueue: scoutTaskQueues(stage).realtime,
    ...REALTIME_ACTIVITY_OPTIONS,
  });
}

export function backgroundActivities(stage: ScoutStage) {
  return proxyActivities<ScoutTemporalActivities>({
    taskQueue: scoutTaskQueues(stage).background,
    ...BACKGROUND_ACTIVITY_OPTIONS,
  });
}

/**
 * Scheduled reports only. The shared background budget gives up after two
 * hours, and the Schedule used to cancel the Workflow at fifteen minutes, so
 * a report whose Activity had not started was missed until the next cron.
 * This occurrence stays queued until a background worker takes it or a day
 * has passed since it was scheduled.
 */
export const SCHEDULED_REPORT_ACTIVITY_OPTIONS = {
  startToCloseTimeout: SCHEDULED_REPORT_RUN_TIMEOUT_MS,
  scheduleToStartTimeout: SCHEDULED_REPORT_START_TIMEOUT_MS,
  scheduleToCloseTimeout: SCHEDULED_REPORT_ATTEMPT_WINDOW_MS,
  heartbeatTimeout: "30 seconds",
  retry: BACKGROUND_ACTIVITY_RETRY_POLICY,
} satisfies QueueActivityOptions;

export function scheduledReportActivities(stage: ScoutStage) {
  return proxyActivities<Pick<ScoutTemporalActivities, "runReport">>({
    taskQueue: scoutReportTaskQueue(stage),
    ...SCHEDULED_REPORT_ACTIVITY_OPTIONS,
  });
}

export function interactiveActivities(stage: ScoutStage) {
  return proxyActivities<ScoutTemporalActivities>({
    taskQueue: scoutTaskQueues(stage).interactive,
    startToCloseTimeout: "30 minutes",
    scheduleToCloseTimeout: "35 minutes",
    heartbeatTimeout: "10 seconds",
    cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
    retry: {
      maximumAttempts: 2,
      initialInterval: "5 seconds",
      backoffCoefficient: 2,
      maximumInterval: "15 seconds",
      nonRetryableErrorTypes: [
        ...NON_RETRYABLE_FAILURES,
        "AmbiguousProviderAttempt",
      ],
    },
  });
}

export function lakeActivities(stage: ScoutStage) {
  return proxyActivities<ScoutTemporalActivities>({
    taskQueue: scoutTaskQueues(stage).lake,
    ...LAKE_ACTIVITY_OPTIONS,
  });
}

/**
 * Each job starts where the last one stopped, and the next scheduled run is
 * the real retry, so this tries twice and then lets go of the queue's one
 * place. An hour covers a full rebuild that waits for main builds.
 */
export const PERSONAL_STORE_ACTIVITY_OPTIONS = {
  startToCloseTimeout: "1 hour",
  scheduleToCloseTimeout: "3 hours",
  heartbeatTimeout: "30 seconds",
  retry: {
    maximumAttempts: 2,
    initialInterval: "1 minute",
    nonRetryableErrorTypes: [...NON_RETRYABLE_FAILURES],
  },
} satisfies QueueActivityOptions;

export function personalStoreActivities(stage: ScoutStage) {
  return proxyActivities<Pick<ScoutTemporalActivities, "runPersonalStoreJob">>({
    taskQueue: scoutPersonalStoreTaskQueue(stage),
    ...PERSONAL_STORE_ACTIVITY_OPTIONS,
  });
}

/**
 * The queue canary's probe budget. A probe does no work, so these bound how
 * long the release gate waits for a poller, not how long work may run.
 */
export const QUEUE_PROBE_ACTIVITY_OPTIONS = {
  startToCloseTimeout: "10 seconds",
  scheduleToCloseTimeout: "1 minute",
  retry: { maximumAttempts: 3 },
} satisfies QueueActivityOptions;

/**
 * The canary probe on a queue that serves nothing else: a reserved
 * `scout-{stage}-{class}-probe` queue, or `gateway`.
 */
export function queueProbeActivities(taskQueue: string) {
  return proxyActivities<Pick<ScoutTemporalActivities, "probeQueue">>({
    taskQueue,
    ...QUEUE_PROBE_ACTIVITY_OPTIONS,
  });
}

// ───────────────────────────────────────────────────────────────────────────
// Durable match pipeline
// ───────────────────────────────────────────────────────────────────────────

export function realtimePipelineActivities(stage: ScoutStage) {
  return proxyActivities<ScoutPipelineActivities>({
    taskQueue: scoutTaskQueues(stage).realtime,
    ...REALTIME_ACTIVITY_OPTIONS,
  });
}

export function backgroundPipelineActivities(stage: ScoutStage) {
  return proxyActivities<ScoutPipelineActivities>({
    taskQueue: scoutTaskQueues(stage).background,
    ...BACKGROUND_ACTIVITY_OPTIONS,
  });
}

export function lakePipelineActivities(stage: ScoutStage) {
  return proxyActivities<ScoutPipelineActivities>({
    taskQueue: scoutTaskQueues(stage).lake,
    ...LAKE_ACTIVITY_OPTIONS,
  });
}

/**
 * The silent post-match backfill's whole reach: one Activity, on background.
 *
 * Typed as a `Pick` of that one name rather than as the full pipeline surface, so
 * the backfill Workflow cannot even NAME the minter, the send, or any other
 * Activity with an effect beyond the render — the silence is what the type
 * admits, not a branch the Workflow chose. Background because it is the
 * render, and the render must never sit in front of a live match.
 */
export function silentPostmatchBackfillActivities(stage: ScoutStage) {
  return proxyActivities<
    Pick<ScoutPipelineActivities, "backfillSilentPostmatchArtifact">
  >({
    taskQueue: scoutTaskQueues(stage).background,
    ...BACKGROUND_ACTIVITY_OPTIONS,
  });
}

/**
 * The one pipeline deviation from the sibling options, and the reason it exists.
 *
 * `deliverNotification` is the single Activity whose retry is itself the
 * hazard: the request may have reached Discord and posted a message before
 * the response was lost, so a second attempt can double-deliver to a user.
 * `maximumAttempts: 1` makes an ambiguous send terminate as one attempt, which
 * the Workflow then records as `unknown-delivery` against that attempt's
 * nonce — the domain's deliberate dead end, left only by an operator who
 * looked. Retrying here would trade a visible stall for an invisible
 * duplicate.
 *
 * The timeouts are stated in `activity-contracts.ts` rather than here,
 * because the Activity derives its own pre-send budget from them: everything
 * it does before contacting Discord is answered inside that budget, so a
 * server-side timeout can only ever mean the Discord request itself went
 * unanswered. Splitting the two numbers across two files is what let a slow
 * object-store read be recorded as an ambiguous send.
 *
 * `WAIT_CANCELLATION_COMPLETED` closes the same hole from the other side: a
 * cancelled Workflow must not walk away from a send whose outcome is still
 * unobserved. The timeouts are Discord's, not the shared realtime budget — a
 * send that has not answered in 30 seconds is already ambiguous, and waiting
 * out the 5-minute realtime window only widens the window in which the
 * Workflow cannot say what happened.
 */
export const NOTIFICATION_DELIVERY_ACTIVITY_OPTIONS = {
  startToCloseTimeout: NOTIFICATION_DELIVERY_START_TO_CLOSE_MS,
  scheduleToCloseTimeout: "2 minutes",
  heartbeatTimeout: NOTIFICATION_DELIVERY_HEARTBEAT_TIMEOUT_MS,
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
  retry: {
    maximumAttempts: 1,
    nonRetryableErrorTypes: [...NON_RETRYABLE_FAILURES],
  },
} satisfies QueueActivityOptions;

export function notificationDeliveryActivities(stage: ScoutStage) {
  return proxyActivities<Pick<ScoutPipelineActivities, "deliverNotification">>({
    taskQueue: scoutTaskQueues(stage).realtime,
    ...NOTIFICATION_DELIVERY_ACTIVITY_OPTIONS,
  });
}
