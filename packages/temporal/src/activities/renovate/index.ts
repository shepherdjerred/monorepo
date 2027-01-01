import { ApplicationFailure, Context } from "@temporalio/activity";
import {
  buildCriticalCveAlertReport,
  selectCriticalCveAlerts,
  type CriticalCveAlertItem,
} from "@shepherdjerred/ops-model/renovate/critical-cve-alert.ts";
import { buildRenovateSweepReminderReport } from "@shepherdjerred/ops-model/renovate/sweep-reminder.ts";
import { RENOVATE_MAX_SCAN_AGE_MS } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { withActivityHeartbeat } from "#activities/activity-heartbeat.ts";
import { safeHeartbeat } from "#activities/agent/agent-task-runtime.ts";
import { ClassifiedCommandError } from "#activities/command-failure.ts";
import { createStructuredLogger } from "#observability/logging.ts";
import {
  boundedProposalInput,
  readOptionalBundleEnrichment,
} from "./bundle-enrichment.ts";
import type { RenovateBundleInput } from "./bundle.ts";
import {
  dispatchRenovateBundle,
  finishIsolatedRenovateDispatch,
  prepareIsolatedRenovateDispatch,
} from "./dispatch.ts";
import { candidatesForDispatch } from "./dispatch-state.ts";
import { rankRenovateUpdates } from "./ranking.ts";
import { MissingInventoryError } from "./ranking-diagnostics.ts";
import { createRenovateStore, type CriticalAlertEntry } from "./store.ts";

const log = createStructuredLogger("renovate.proposal");

async function withDispatchHeartbeat<T>(
  phase: string,
  run: () => Promise<T>,
): Promise<T> {
  return await withActivityHeartbeat(
    {
      intervalMs: 15_000,
      immediate: true,
      heartbeat: () => {
        safeHeartbeat({ phase });
      },
    },
    run,
  );
}

export const renovateAutomationActivities = {
  async refreshRenovateRanking() {
    const startedAt = new Date();
    const store = createRenovateStore();
    const ranking = await collectAndSaveRanking(store, startedAt);
    await store.writeScanAttempt({
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      status: "succeeded",
      baseSha: ranking.baseSha,
    });
    return {
      scannedAt: ranking.scannedAt,
      baseSha: ranking.baseSha,
      coverage: ranking.coverage,
      total: ranking.candidates.length,
    };
  },
  async evaluateRenovateCriticalCveAlerts(startedAt: string): Promise<{
    alerts: CriticalCveAlertItem[];
    report?: ReturnType<typeof buildCriticalCveAlertReport>;
  }> {
    const store = createRenovateStore();
    const [snapshot, sentRecord] = await Promise.all([
      store.readRanking(),
      store.readCriticalAlerts(),
    ]);
    if (snapshot === undefined) return { alerts: [] };
    const alerts = selectCriticalCveAlerts({
      snapshot,
      sentState: sentRecord.value,
    });
    return alerts.length === 0
      ? { alerts: [] }
      : {
          alerts,
          report: buildCriticalCveAlertReport({ alerts, snapshot, startedAt }),
        };
  },
  async recordRenovateCriticalCveAlertsSent(
    alerts: readonly CriticalCveAlertItem[],
    alertedAt: string,
  ) {
    if (alerts.length === 0) return;
    const store = createRenovateStore();
    const existing = await store.readCriticalAlerts();
    const nextSent: Record<string, CriticalAlertEntry> = {
      ...existing.value.sent,
    };
    for (const alert of alerts) {
      nextSent[alert.fingerprint] = {
        alertedAt,
        candidateId: alert.candidateId,
        packageName: alert.packageName,
        advisoryIds: [...alert.advisoryIds],
      };
    }
    await store.writeCriticalAlerts({
      value: { schemaVersion: 1, sent: nextSent },
      ...(existing.etag === undefined ? {} : { etag: existing.etag }),
    });
  },
  async buildWeeklyRenovateSweepReminder(startedAt: string) {
    const snapshot = await createRenovateStore().readRanking();
    return buildRenovateSweepReminderReport({ snapshot, startedAt });
  },
  async dispatchRenovateBundle(
    input: Parameters<typeof dispatchRenovateBundle>[0],
  ) {
    return await withDispatchHeartbeat("renovate-dispatch", () =>
      dispatchRenovateBundle(input),
    );
  },
  async prepareIsolatedRenovateDispatch(
    input: Parameters<typeof prepareIsolatedRenovateDispatch>[0],
  ) {
    return await withDispatchHeartbeat("renovate-dispatch-admission", () =>
      prepareIsolatedRenovateDispatch(input),
    );
  },
  async finishIsolatedRenovateDispatch(
    input: Parameters<typeof finishIsolatedRenovateDispatch>[0],
    attempt: Parameters<typeof finishIsolatedRenovateDispatch>[1],
  ) {
    return await withDispatchHeartbeat("renovate-dispatch-publication", () =>
      finishIsolatedRenovateDispatch(
        input,
        attempt,
        undefined,
        Context.current().cancellationSignal,
      ),
    );
  },
  async loadRenovateProposalCanary(
    candidateId?: string,
  ): Promise<RenovateBundleInput | undefined> {
    const store = createRenovateStore();
    const now = Date.now();
    const [snapshot, dispatch] = await Promise.all([
      store.readRanking(),
      store.readDispatch(),
    ]);
    if (
      snapshot === undefined ||
      now - Date.parse(snapshot.scannedAt) > RENOVATE_MAX_SCAN_AGE_MS
    ) {
      return undefined;
    }
    const eligible = candidatesForDispatch(snapshot, dispatch, now);
    const candidates =
      candidateId === undefined
        ? eligible
        : eligible.filter(({ id }) => id === candidateId);
    if (candidateId !== undefined && candidates.length === 0) {
      throw ApplicationFailure.nonRetryable(
        "The requested candidate is unavailable for Renovate proposal verification.",
        "RenovateCanaryCandidateUnavailable",
      );
    }
    // The proposal worker checks tools and pins on current main before
    // limiting the model offer.
    return await boundedProposalInput(
      {
        candidates,
        rankedBaseSha: snapshot.baseSha,
      },
      () => readOptionalBundleEnrichment(snapshot, log),
    );
  },
};

async function collectAndSaveRanking(
  store: ReturnType<typeof createRenovateStore>,
  startedAt: Date,
) {
  try {
    const collected = await rankRenovateUpdates(
      startedAt,
      await store.readRanking(),
    );
    const ranking = await store.writeRanking(
      collected.snapshot,
      collected.artifact,
    );
    return ranking;
  } catch (error: unknown) {
    // Runner diagnostics may contain registry authentication details. The
    // Persist only the cloned revision, counts and allowlisted status codes.
    await store.writeScanAttempt({
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      status: "failed",
      reason: scanFailureReason(error),
      ...(error instanceof MissingInventoryError
        ? { baseSha: error.baseSha, inventoryFailure: error.inventoryFailure }
        : {}),
    });
    throw error;
  }
}

function scanFailureReason(error: unknown): string {
  if (error instanceof MissingInventoryError) return error.reason;
  if (error instanceof ClassifiedCommandError)
    return `The Renovate scan failed: ${error.summary}. See Temporal.`;
  return "The Renovate scan or snapshot write failed. See Temporal.";
}
