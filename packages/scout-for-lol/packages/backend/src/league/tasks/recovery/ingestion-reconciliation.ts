import {
  getBackfilledThroughAt,
  getLastSuccessfulPollAt,
  getReconciliationCompletedAt,
  setBackfilledThroughAt,
  setReconciliationCompletedAt,
} from "#src/league/tasks/recovery/app-state.ts";
import { detectDowntime } from "#src/league/tasks/recovery/detect-downtime.ts";
import { sendOfflineNotification } from "#src/league/tasks/recovery/offline-notification.ts";
import { backfillMatchesToS3 } from "#src/league/tasks/recovery/backfill-to-s3.ts";
import { createLogger } from "#src/logger.ts";
import { downtimeDetectedTotal } from "#src/metrics/index.ts";
import { ingestionReconciliationSkipsTotal } from "#src/metrics/recovery.ts";
import * as Sentry from "@sentry/bun";
import { drainAliasAttempts } from "#src/scout-client/alias-attempts/identity-alias-attempts.ts";
import { reconcileAcceptedClientEvidence } from "#src/scout-client/reconciliation.ts";
import { reconcileRawClientObservations } from "#src/scout-client/archive/reconciliation.ts";
import { reconcileMatchHistory } from "#src/temporal/match/history-recovery.ts";
import { reconcileRawRiotPayloads } from "#src/evidence/raw-riot.ts";
import { PendingArchiveError } from "#src/storage/raw-json.ts";

const logger = createLogger("ingestion-reconciliation");
const DURABLE_OUTBOX_PHASES = new Set<string>([
  "raw-client-archive",
  "raw-riot-archive",
]);

let isReconciliationInProgress = false;
let reconciliationStartTime: number | undefined;

// Under the 60-second schedule cadence ordinary scheduled runs never land
// inside this window, but the queue-serialized duplicate of a boot+schedule
// coincidence dequeues seconds after the prior run finished.
const RECENT_COMPLETION_WINDOW_MS = 30_000;

export function resetReconciliationState(): void {
  isReconciliationInProgress = false;
  reconciliationStartTime = undefined;
}

function shouldSkipInFlightRun(): boolean {
  if (!isReconciliationInProgress) {
    return false;
  }

  const elapsed =
    reconciliationStartTime === undefined
      ? 0
      : Date.now() - reconciliationStartTime;

  // Check if the lock is stale (stuck for over 30 minutes — a downtime
  // backfill legitimately runs far longer than a poll)
  if (elapsed > 30 * 60 * 1000) {
    logger.error(
      `⚠️  Reconciliation lock timeout detected after ${Math.round(elapsed / 1000).toString()}s, force-resetting stale lock`,
    );
    ingestionReconciliationSkipsTotal.inc({ reason: "timeout_reset" });
    Sentry.captureMessage(
      "Ingestion reconciliation lock timeout - force reset",
      {
        level: "warning",
        tags: { source: "ingestion-reconciliation" },
        extra: { elapsedMs: elapsed },
      },
    );
    isReconciliationInProgress = false;
    reconciliationStartTime = undefined;
    return false;
  }

  logger.info(
    `⏸️  Ingestion reconciliation already in progress (${Math.round(elapsed / 1000).toString()}s elapsed), skipping this run`,
  );
  ingestionReconciliationSkipsTotal.inc({ reason: "concurrent_run" });
  return true;
}

async function shouldSkipRecentlyCompletedRun(): Promise<boolean> {
  const completedAt = await getReconciliationCompletedAt();
  const sinceCompleted =
    completedAt === undefined ? undefined : Date.now() - completedAt.getTime();
  if (
    sinceCompleted === undefined ||
    sinceCompleted >= RECENT_COMPLETION_WINDOW_MS
  ) {
    return false;
  }

  logger.info(
    `⏭️  Ingestion reconciliation completed ${Math.round(sinceCompleted / 1000).toString()}s ago, skipping this run`,
  );
  ingestionReconciliationSkipsTotal.inc({ reason: "recent_completion" });
  return true;
}

export async function runIngestionReconciliation(): Promise<void> {
  // The schedule-triggered and gateway-ready workflows carry different
  // workflow IDs, so Temporal cannot deduplicate them against each other
  // during downtime recovery. Exactly one backend replica executes the
  // background activity queue (replicas: 1, Recreate strategy in the homelab
  // scout chart) and its worker runs one activity at a time
  // (`WORK_QUEUE_SLOTS` in activity-worker-plan.ts), so the
  // overlapping start dequeues only after the prior run finished — that
  // ordering is what lets the completion-recency check reliably observe the
  // previous run. The checkpoint lives on the BotState row rather than in
  // memory so it survives a restart, which is how the boot-time duplicate
  // right after a rollout also skips. The in-flight flag cannot fire under
  // that serialization; it stays as defense in case worker concurrency ever
  // changes, and it is claimed before the first await so the check-and-set
  // stays atomic under the event loop. Skipping is safe: the fixed schedule
  // retries within a minute and the boot-time start is best-effort.
  if (shouldSkipInFlightRun()) {
    return;
  }
  isReconciliationInProgress = true;
  reconciliationStartTime = Date.now();
  try {
    if (await shouldSkipRecentlyCompletedRun()) {
      return;
    }
    await reconcileIngestion();
    // Success only: a failed run must not suppress the queued retry.
    await setReconciliationCompletedAt(new Date());
  } finally {
    isReconciliationInProgress = false;
    reconciliationStartTime = undefined;
  }
}

async function reconcileIngestion(): Promise<void> {
  logger.info("Running ingestion reconciliation");
  for (const [phase, reconcile] of [
    ["raw-client-archive", reconcileRawClientObservations],
    ["raw-riot-archive", reconcileRawRiotPayloads],
    // Before client-evidence, so observations a resolved alias just re-queued
    // are recovered in this same run.
    ["identity-aliases", drainAliasAttempts],
    ["client-evidence", reconcileAcceptedClientEvidence],
    ["match-history", reconcileMatchHistory],
  ] as const) {
    try {
      await reconcile();
    } catch (error) {
      if (
        DURABLE_OUTBOX_PHASES.has(phase) &&
        error instanceof PendingArchiveError &&
        !error.shouldEscalate
      ) {
        logger.warn(
          `Reconciliation deferred for ${phase} on transient storage error; durable work remains retryable`,
          error,
        );
        continue;
      }
      logger.error(
        `Reconciliation failed for ${phase}; durable client work remains retryable`,
        error,
      );
      Sentry.captureException(error, {
        tags: { source: "ingestion-reconciliation", phase },
      });
    }
  }
  await reconcileDowntimeIngestion();
}

async function reconcileDowntimeIngestion(): Promise<void> {
  const lastPollAt = await getLastSuccessfulPollAt();
  const startupAt = new Date();
  const downtime = detectDowntime(lastPollAt, startupAt);

  if (!downtime.downtimeDetected) {
    logger.info(
      lastPollAt === undefined
        ? "First startup ever, no recovery needed"
        : `No significant downtime detected (${downtime.downtimeDurationMs.toString()}ms since last poll)`,
    );
    return;
  }

  const downtimeMinutes = Math.round(downtime.downtimeDurationMs / (60 * 1000));
  const downtimeHours = Math.round(downtimeMinutes / 60);
  logger.info(
    `Downtime detected: ~${downtimeHours.toString()} hours (${downtimeMinutes.toString()} minutes)`,
  );

  if (downtime.shouldNotifyOffline) {
    downtimeDetectedTotal.inc({ severity: "offline_notification" });
    logger.info("Downtime exceeds 1 day, sending offline notification");
    try {
      await sendOfflineNotification(downtime.lastPollAt ?? startupAt);
    } catch (error) {
      logger.error("Failed to send offline notification:", error);
      Sentry.captureException(error, {
        tags: { source: "ingestion-reconciliation-notification" },
      });
    }
  }

  if (downtime.shouldBackfill && downtime.lastPollAt !== undefined) {
    // Downtime is measured from the last poll, but a window an earlier run
    // already backfilled is not backfilled again. Without this, a poll that
    // stays stalled while the process is up re-scans [lastPollAt, now] on
    // every run: on 2026-10-11 each run grew past 14 minutes and held the
    // one-at-a-time background queue that renders post-match reports.
    const backfilledThroughAt = await getBackfilledThroughAt();
    const backfillStart =
      backfilledThroughAt !== undefined &&
      backfilledThroughAt > downtime.lastPollAt
        ? backfilledThroughAt
        : downtime.lastPollAt;
    logger.info(
      `Starting S3 backfill for missed matches since ${backfillStart.toISOString()}`,
    );
    try {
      const result = await backfillMatchesToS3(backfillStart, startupAt);
      // Record only what was fully archived. The scan stops 30 minutes short
      // of startupAt, and a partial Riot failure must be retried next run.
      if (result.completeThrough !== undefined) {
        await setBackfilledThroughAt(result.completeThrough);
      }
      logger.info(
        `Backfill completed: ${result.totalMatchesSaved.toString()} matches saved to S3`,
      );
    } catch (error) {
      logger.error("Backfill failed:", error);
      Sentry.captureException(error, {
        tags: { source: "ingestion-reconciliation-backfill" },
      });
      throw error;
    }
  }

  logger.info("Ingestion reconciliation complete");
}
