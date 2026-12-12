import {
  ActivityFailure,
  isCancellation,
  patched,
  proxyActivities,
} from "@temporalio/workflow";
import type { OpsActivities } from "#activities/ops/ops-activities.ts";
import type {
  OpsCollectorOutcome,
  OpsPublishSummary,
} from "#activities/ops/ops-publish.ts";
import type {
  SourceId,
  SourceInputId,
} from "@shepherdjerred/ops-model/snapshot.ts";
import type { DigestKind as OpsDigestKind } from "@shepherdjerred/ops-model/digest.ts";
import { TASK_QUEUES, type TaskQueue } from "#shared/task-queues.ts";

type CollectorName = {
  [K in keyof OpsActivities]: K extends `collectOps${string}` ? K : never;
}[keyof OpsActivities];

/**
 * One collector Activity per source, so each upstream fails on its own.
 * Every `SourceId` must appear exactly once; the publish Activity rejects a
 * snapshot that misses a source, and a unit test checks this list.
 */
export const OPS_COLLECTORS: readonly (readonly [SourceId, CollectorName])[] = [
  ["alerts", "collectOpsAlerts"],
  ["kubernetes", "collectOpsKubernetes"],
  ["argocd", "collectOpsArgocd"],
  ["talos", "collectOpsTalos"],
  ["ci", "collectOpsCi"],
  ["github", "collectOpsGithub"],
  ["renovate", "collectOpsRenovate"],
  ["tracker", "collectOpsTracker"],
  ["experiments", "collectOpsExperiments"],
  ["bugsink", "collectOpsBugsink"],
  ["analytics", "collectOpsAnalytics"],
  ["probes", "collectOpsProbes"],
  ["logs", "collectOpsLogs"],
  ["traces", "collectOpsTraces"],
  ["maintenance", "collectOpsMaintenance"],
  ["temporal", "collectOpsTemporal"],
  ["ai", "collectOpsAi"],
];

// A snapshot is superseded every five minutes, so a collector gets one quick
// retry and then reports its source as failed rather than holding the run.
function activitiesOn(activityQueue: TaskQueue) {
  const collectors = proxyActivities<OpsActivities>({
    taskQueue: activityQueue,
    startToCloseTimeout: "60 seconds",
    retry: {
      maximumAttempts: 2,
      initialInterval: "5 seconds",
      maximumInterval: "5 seconds",
    },
  });

  const { assembleAndPublishOpsSnapshot } = proxyActivities<OpsActivities>({
    taskQueue: activityQueue,
    startToCloseTimeout: "30 seconds",
    retry: {
      maximumAttempts: 3,
      initialInterval: "5 seconds",
      backoffCoefficient: 2,
      maximumInterval: "20 seconds",
    },
  });

  // The dashboard renders and sends the digest and is idempotent per period,
  // so a retried trigger never sends twice.
  const { triggerOpsDigest } = proxyActivities<OpsActivities>({
    taskQueue: activityQueue,
    startToCloseTimeout: "2 minutes",
    retry: {
      maximumAttempts: 3,
      initialInterval: "30 seconds",
      backoffCoefficient: 2,
      maximumInterval: "2 minutes",
    },
  });
  return { collectors, assembleAndPublishOpsSnapshot, triggerOpsDigest };
}

const legacyActivities = activitiesOn(TASK_QUEUES.INFRA);
const isolatedActivities = activitiesOn(TASK_QUEUES.OPS);
export const OPS_QUEUE_PATCH = "ops-isolated-activity-queue";

function activitiesForRun() {
  return patched(OPS_QUEUE_PATCH) ? isolatedActivities : legacyActivities;
}

function failureReason(error: unknown): string {
  if (error instanceof ActivityFailure && error.cause !== undefined) {
    return error.cause.message;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * The traces collector was added after this workflow first shipped. Runs
 * whose history predates it replay without scheduling it and report the
 * source as not collected, which keeps their replay deterministic.
 */
export const OPS_TRACES_PATCH = "ops-traces-collector";
export const OPS_TEMPORAL_PATCH = "ops-temporal-schedules-collector";
export const OPS_TRACKER_PATCH = "ops-tracker-source";
export const OPS_ANALYTICS_PATCH = "ops-analytics-source";
export const OPS_EXPERIMENTS_PATCH = "ops-experiments-collector";

function recordedCollectorFor(
  source: SourceId,
  collector: CollectorName,
  collectTracker: boolean,
  collectAnalytics: boolean,
): readonly [SourceInputId, CollectorName] {
  if (source === "tracker" && !collectTracker) {
    return ["linear", "collectOpsLinear"];
  }
  if (source === "analytics" && !collectAnalytics) {
    return ["posthog", "collectOpsPosthog"];
  }
  return [source, collector];
}

export async function runOpsSnapshot(): Promise<OpsPublishSummary> {
  const { collectors, assembleAndPublishOpsSnapshot } = activitiesForRun();
  const collectTraces = patched(OPS_TRACES_PATCH);
  const collectTemporal = patched(OPS_TEMPORAL_PATCH);
  const collectTracker = patched(OPS_TRACKER_PATCH);
  const collectAnalytics = patched(OPS_ANALYTICS_PATCH);
  const collectExperiments = patched(OPS_EXPERIMENTS_PATCH);
  const outcomes = await Promise.all(
    OPS_COLLECTORS.filter(
      ([source]) => source !== "experiments" || collectExperiments,
    ).map(async ([source, collector]): Promise<OpsCollectorOutcome | null> => {
      const [recordedSource, recordedCollector] = recordedCollectorFor(
        source,
        collector,
        collectTracker,
        collectAnalytics,
      );
      if (
        (source === "traces" && !collectTraces) ||
        (source === "temporal" && !collectTemporal)
      ) {
        return {
          source,
          ok: false,
          error: "not collected by this workflow build",
        };
      }
      try {
        const result = await collectors[recordedCollector]();
        return result === null
          ? null
          : { source: recordedSource, ok: true, result };
      } catch (error: unknown) {
        if (isCancellation(error)) {
          throw error;
        }
        return {
          source: recordedSource,
          ok: false,
          error: failureReason(error),
        };
      }
    }),
  );
  return await assembleAndPublishOpsSnapshot({
    outcomes: outcomes.filter((outcome) => outcome !== null),
  });
}

export async function runOpsDigest(input: { kind: OpsDigestKind }) {
  const { triggerOpsDigest } = activitiesForRun();
  return await triggerOpsDigest(input.kind);
}
