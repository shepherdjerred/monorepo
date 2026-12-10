// Frozen coordinator ticks from before the RAM golden kind, as on main after
// inspection tracking (#5489): record when tracking began, inspect, take the
// bounded-stalls policy from its patch marker, record, age out a stuck queued
// request, publish a pending NVMe golden snapshot, then submit at most one
// request. Operator signals are omitted; they schedule no commands.
import {
  condition,
  defineSignal,
  patched,
  proxyActivities,
  setHandler,
  upsertMemo,
  uuid4,
} from "@temporalio/workflow";
import type { CiMaintenanceActivities } from "#activities/maintenance/ci-maintenance.ts";
import type { CiWorkspaceGoldenActivities } from "#activities/maintenance/ci-workspace-golden.ts";
import {
  initialMaintenanceState,
  nextMaintenanceCandidate,
  queuedMaintenanceAgeOut,
  recordGoldenSnapshot,
  recordMaintenanceObservation,
  type MaintenanceObservation,
  type MaintenancePolicy,
  type MaintenanceRequest,
  type MaintenanceState,
} from "#shared/ci-maintenance.ts";

const repo = proxyActivities<CiMaintenanceActivities>({
  taskQueue: "repo-automation",
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 3, initialInterval: "10 seconds" },
});
const submit = proxyActivities<CiMaintenanceActivities>({
  taskQueue: "repo-automation",
  startToCloseTimeout: "1 minute",
  retry: { maximumAttempts: 1 },
});
const ageOut = proxyActivities<CiMaintenanceActivities>({
  taskQueue: "repo-automation",
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 1 },
});
const infra = proxyActivities<CiWorkspaceGoldenActivities>({
  taskQueue: "infra",
  startToCloseTimeout: "20 minutes",
  heartbeatTimeout: "2 minutes",
  retry: { maximumAttempts: 3, initialInterval: "30 seconds" },
});

async function ageOutQueued(
  state: MaintenanceState,
  seen: MaintenanceObservation,
  policy: MaintenancePolicy,
): Promise<void> {
  if (!policy.bounded) return;
  const request = queuedMaintenanceAgeOut(state, seen);
  const checkedAt = seen.observedAt;
  if (request === undefined || checkedAt === undefined) return;
  try {
    const result = await ageOut.cancelStuckCiMaintenance(request);
    request.lastQueueCheck = result.outcome;
    if (result.outcome === "canceled" || result.outcome === "uncertain")
      request.cancelRequestedAt = checkedAt;
  } catch {
    request.lastQueueCheck = "failed";
  }
}

async function publishPendingGolden(state: MaintenanceState): Promise<void> {
  const snapshot = state.goldenSnapshot;
  if (snapshot === undefined || snapshot === null) return;
  try {
    const result = await infra.publishCiWorkspaceGoldenSnapshot(snapshot);
    recordGoldenSnapshot(state, result.snapshot);
  } catch {
    state.observation = "snapshot failed";
  }
}

async function submitPending(state: MaintenanceState): Promise<void> {
  if (state.pending === null) return;
  try {
    const pipeline = await submit.submitCiMaintenance(state.pending);
    if (pipeline === null) state.pending = null;
    else state.pending.pipeline = pipeline;
  } catch {
    state.observation = "submission uncertain";
  }
}

export async function runCiMaintenanceCoordinator(
  state: MaintenanceState = initialMaintenanceState(),
): Promise<never> {
  let requested = true;
  setHandler(defineSignal("maintenanceTick"), () => {
    requested = true;
  });
  for (;;) {
    await condition(() => requested);
    requested = false;
    if (
      patched("ci-maintenance-inspection-tracking-v1") &&
      state.inspectionTrackedSince === undefined
    ) {
      state.inspectionTrackedSince = new Date().toISOString();
      upsertMemo({ ciMaintenance: state });
    }
    try {
      const seen = await repo.inspectCiMaintenance(state.pending);
      const policy: MaintenancePolicy = {
        bounded: patched("ci-maintenance-bounded-stalls-v1"),
      };
      recordMaintenanceObservation(state, seen, policy);
      await ageOutQueued(state, seen, policy);
      await publishPendingGolden(state);
      if (!seen.enabled || state.pending !== null || seen.busy) continue;
      const next = nextMaintenanceCandidate(state, seen.candidates, policy);
      if (next === undefined) continue;
      const request: MaintenanceRequest = {
        ...next,
        requestId: uuid4(),
        pipeline: null,
      };
      state.pending =
        policy.bounded && seen.observedAt !== undefined
          ? { ...request, queuedSince: seen.observedAt }
          : request;
      await submitPending(state);
    } catch {
      state.observation = "inspection failed";
    } finally {
      upsertMemo({ ciMaintenance: state });
    }
  }
}
