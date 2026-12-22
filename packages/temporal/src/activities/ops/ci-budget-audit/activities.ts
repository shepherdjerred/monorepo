import { Context } from "@temporalio/activity";
import {
  trackerRunnerActor,
  type TrackerRunnerActor,
} from "#activities/maintenance/tracker-client.ts";
import { createStructuredLogger } from "#observability/logging.ts";
import {
  collectCiBudgetAuditData,
  type CollectedCiBudgetData,
} from "./collect.ts";
import { evaluateCiBudgets } from "./evaluate.ts";
import {
  liveCiBudgetTracker,
  syncBreachesToTracker,
  type CiBudgetTracker,
} from "./tracker.ts";
import {
  DEFAULT_CI_BUDGET_THRESHOLDS,
  type CiBudgetAuditResult,
  type CiBudgetThresholds,
} from "./types.ts";

const AUDIT_DEADLINE_MS = 300_000;
const logger = createStructuredLogger("ops.ci-budget-audit");

function requiredEnvironment(key: string): string {
  const value = Bun.env[key]?.trim();
  if (value === undefined || value === "") {
    throw new Error(`${key} is required for the weekly CI budget audit`);
  }
  return value;
}

function woodpeckerConfigFromEnv() {
  const repoId = Number(requiredEnvironment("WOODPECKER_REPO_ID"));
  if (!Number.isSafeInteger(repoId) || repoId <= 0) {
    throw new Error("WOODPECKER_REPO_ID must be a positive integer");
  }
  return {
    baseUrl: requiredEnvironment("WOODPECKER_URL"),
    token: requiredEnvironment("WOODPECKER_TOKEN"),
    repoId,
  };
}

function logSourceFailure(source: string, error: unknown): void {
  // Never log upstream response bodies or credentials.
  logger("warning", "Weekly CI budget audit source degraded", {
    source,
    failure: error instanceof Error ? error.name : "UnknownError",
  });
}

export type CiBudgetAuditActivityDependencies = {
  readonly now?: () => Date;
  readonly thresholds?: CiBudgetThresholds;
  readonly collect?: (
    signal: AbortSignal,
    heartbeat: (detail: string) => void,
    now: Date,
  ) => Promise<CollectedCiBudgetData>;
  readonly createTracker?: (
    actor: TrackerRunnerActor,
    signal: AbortSignal,
  ) => CiBudgetTracker;
  readonly resolveActor?: () => TrackerRunnerActor;
  readonly getSignal?: () => AbortSignal;
  readonly heartbeat?: (detail: string) => void;
};

export function createCiBudgetAuditActivities(
  dependencies: CiBudgetAuditActivityDependencies = {},
) {
  return {
    async runCiBudgetAudit(): Promise<CiBudgetAuditResult> {
      const parentSignal =
        dependencies.getSignal?.() ?? Context.current().cancellationSignal;
      const signal = AbortSignal.any([
        parentSignal,
        AbortSignal.timeout(AUDIT_DEADLINE_MS),
      ]);
      const heartbeat =
        dependencies.heartbeat ??
        ((detail: string) => {
          Context.current().heartbeat(detail);
        });
      const now = dependencies.now?.() ?? new Date();
      const thresholds =
        dependencies.thresholds ?? DEFAULT_CI_BUDGET_THRESHOLDS;

      const collected =
        dependencies.collect === undefined
          ? await collectCiBudgetAuditData({
              now,
              woodpecker: woodpeckerConfigFromEnv(),
              signal,
              heartbeat,
              onSourceFailure: logSourceFailure,
            })
          : await dependencies.collect(signal, heartbeat, now);

      heartbeat("evaluate");
      const evaluation = evaluateCiBudgets(collected.input, thresholds);

      if (evaluation.breaches.length === 0) {
        logger("info", "Weekly CI budget audit passed with zero breaches", {
          isoWeek: evaluation.isoWeek,
          degradedSources: collected.degradedSources,
          summary: evaluation.summary,
        });
        return {
          isoWeek: evaluation.isoWeek,
          windowStartIso: evaluation.windowStartIso,
          windowEndIso: evaluation.windowEndIso,
          breachCount: 0,
          trackerWritesPaused: false,
          degradedSources: collected.degradedSources,
          actions: [],
          summary: evaluation.summary,
        };
      }

      heartbeat("tracker:sync");
      const actor =
        dependencies.resolveActor?.() ??
        trackerRunnerActor(
          "Temporal weekly CI budget audit",
          "CiBudgetAuditContextError",
        );
      const tracker = (dependencies.createTracker ?? liveCiBudgetTracker)(
        actor,
        signal,
      );
      const sync = await syncBreachesToTracker(tracker, evaluation);

      logger("info", "Weekly CI budget audit synced breaches to Tracker", {
        isoWeek: evaluation.isoWeek,
        breachCount: evaluation.breaches.length,
        trackerWritesPaused: sync.trackerWritesPaused,
        degradedSources: collected.degradedSources,
        actions: sync.actions,
      });

      return {
        isoWeek: evaluation.isoWeek,
        windowStartIso: evaluation.windowStartIso,
        windowEndIso: evaluation.windowEndIso,
        breachCount: evaluation.breaches.length,
        trackerWritesPaused: sync.trackerWritesPaused,
        degradedSources: collected.degradedSources,
        actions: sync.actions,
        summary: evaluation.summary,
      };
    },
  };
}

export const ciBudgetAuditActivities = createCiBudgetAuditActivities();
export type CiBudgetAuditActivities = typeof ciBudgetAuditActivities;
