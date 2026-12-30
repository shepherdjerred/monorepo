import {
  ActivityFailure,
  deprecatePatch,
  isCancellation,
  patched,
  proxyActivities,
} from "@temporalio/workflow";
import type { OpsActivities } from "#activities/ops/ops-activities.ts";
import type {
  OpsCollectorOutcome,
  OpsPublishSummary,
} from "#activities/ops/ops-publish.ts";
import type { OpsSnapshotTransportOutcome } from "#activities/ops/facets/renovate-snapshot-transport.ts";
import type { SourceId } from "@shepherdjerred/ops-model/snapshot.ts";
import type { DigestKind as OpsDigestKind } from "@shepherdjerred/ops-model/digest.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { FIRST_PARTY_OUTAGE_RETRY } from "#workflows/infra/first-party-retry.ts";

type CollectorName = Exclude<
  Extract<keyof OpsActivities, `collectOps${string}`>,
  "collectOpsRenovatePacked" | `collectOpsPacked${string}`
>;

type PackedCollectorName = Extract<
  keyof OpsActivities,
  `collectOpsPacked${string}`
>;

/**
 * One collector Activity per source, so each upstream fails on its own.
 * Every `SourceId` must appear exactly once; the publish Activity rejects a
 * snapshot that misses a source, and a unit test checks this list.
 */
export const OPS_COLLECTORS: readonly (readonly [
  SourceId,
  CollectorName,
  PackedCollectorName,
])[] = [
  ["alerts", "collectOpsAlerts", "collectOpsPackedAlerts"],
  ["kubernetes", "collectOpsKubernetes", "collectOpsPackedKubernetes"],
  ["argocd", "collectOpsArgocd", "collectOpsPackedArgocd"],
  ["talos", "collectOpsTalos", "collectOpsPackedTalos"],
  ["ci", "collectOpsCi", "collectOpsPackedCi"],
  ["github", "collectOpsGithub", "collectOpsPackedGithub"],
  ["renovate", "collectOpsRenovate", "collectOpsPackedRenovate"],
  ["tracker", "collectOpsTracker", "collectOpsPackedTracker"],
  ["experiments", "collectOpsExperiments", "collectOpsPackedExperiments"],
  ["bugsink", "collectOpsBugsink", "collectOpsPackedBugsink"],
  ["analytics", "collectOpsAnalytics", "collectOpsPackedAnalytics"],
  ["probes", "collectOpsProbes", "collectOpsPackedProbes"],
  ["logs", "collectOpsLogs", "collectOpsPackedLogs"],
  ["traces", "collectOpsTraces", "collectOpsPackedTraces"],
  ["maintenance", "collectOpsMaintenance", "collectOpsPackedMaintenance"],
  ["temporal", "collectOpsTemporal", "collectOpsPackedTemporal"],
  ["ai", "collectOpsAi", "collectOpsPackedAi"],
];

// A snapshot is superseded every five minutes, so a collector gets one quick
// retry and then reports its source as failed rather than holding the run.
const collectors = proxyActivities<OpsActivities>({
  taskQueue: TASK_QUEUES.OPS,
  startToCloseTimeout: "60 seconds",
  retry: {
    maximumAttempts: 2,
    initialInterval: "5 seconds",
    maximumInterval: "5 seconds",
  },
});

const { assembleAndPublishOpsSnapshot, assembleAndPublishPackedOpsSnapshot } =
  proxyActivities<OpsActivities>({
    taskQueue: TASK_QUEUES.OPS,
    startToCloseTimeout: "30 seconds",
    // With 125s of collector attempts, inside the five-minute execution.
    scheduleToCloseTimeout: "150 seconds",
    // A lost response at worst leaves one extra row in the snapshot history.
    retry: FIRST_PARTY_OUTAGE_RETRY,
  });

// The dashboard renders and sends the digest and is idempotent per period,
// so a retried trigger never sends twice.
const { triggerOpsDigest } = proxyActivities<OpsActivities>({
  taskQueue: TASK_QUEUES.OPS,
  startToCloseTimeout: "2 minutes",
  retry: {
    maximumAttempts: 3,
    initialInterval: "30 seconds",
    backoffCoefficient: 2,
    maximumInterval: "2 minutes",
  },
});

function failureReason(error: unknown): string {
  if (error instanceof ActivityFailure && error.cause !== undefined) {
    return error.cause.message;
  }
  return error instanceof Error ? error.message : String(error);
}

async function runCollectorSafely<T>(
  source: SourceId,
  collect: () => Promise<T | null>,
): Promise<T | { source: SourceId; ok: false; error: string } | null> {
  try {
    return await collect();
  } catch (error: unknown) {
    if (isCancellation(error)) {
      throw error;
    }
    return {
      source,
      ok: false,
      error: failureReason(error),
    };
  }
}

export const OPS_EXPERIMENTS_PATCH = "ops-experiments-collector";
const OPS_RENOVATE_TRANSPORT_PATCH = "ops-renovate-packed-facet";
export const OPS_ALL_PACKED_TRANSPORT_PATCH = "ops-all-packed-outcomes";

export async function runOpsSnapshot(): Promise<OpsPublishSummary> {
  deprecatePatch("ops-isolated-activity-queue");
  deprecatePatch("ops-traces-collector");
  deprecatePatch("ops-temporal-schedules-collector");
  deprecatePatch("ops-tracker-source");
  deprecatePatch("ops-analytics-source");
  const collectExperiments = patched(OPS_EXPERIMENTS_PATCH);
  const packRenovate = patched(OPS_RENOVATE_TRANSPORT_PATCH);
  const packAll = patched(OPS_ALL_PACKED_TRANSPORT_PATCH);
  const activeCollectors = OPS_COLLECTORS.filter(
    ([source]) => source !== "experiments" || collectExperiments,
  );
  if (packAll || packRenovate) {
    const outcomes = await Promise.all(
      activeCollectors.map(
        ([
          source,
          collector,
          packedCollector,
        ]): Promise<OpsSnapshotTransportOutcome | null> =>
          runCollectorSafely<OpsSnapshotTransportOutcome>(source, async () => {
            if (packAll) {
              return await collectors[packedCollector]();
            }
            if (source === "renovate") {
              return await collectors.collectOpsRenovatePacked();
            }
            const result = await collectors[collector]();
            return result === null ? null : { source, ok: true, result };
          }),
      ),
    );
    return await assembleAndPublishPackedOpsSnapshot({
      outcomes: outcomes.filter((outcome) => outcome !== null),
    });
  }
  const legacyOutcomes = await Promise.all(
    activeCollectors.map(
      ([source, collector]): Promise<OpsCollectorOutcome | null> =>
        runCollectorSafely<OpsCollectorOutcome>(source, async () => {
          const result = await collectors[collector]();
          return result === null ? null : { source, ok: true, result };
        }),
    ),
  );
  return await assembleAndPublishOpsSnapshot({
    outcomes: legacyOutcomes.filter((outcome) => outcome !== null),
  });
}

export async function runOpsDigest(input: { kind: OpsDigestKind }) {
  deprecatePatch("ops-isolated-activity-queue");
  return await triggerOpsDigest(input.kind);
}
