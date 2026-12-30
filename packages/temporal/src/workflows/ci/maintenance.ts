import {
  ActivityFailure,
  ApplicationFailure,
  condition,
  continueAsNew,
  defineSignal,
  log,
  patched,
  proxyActivities,
  setHandler,
  uuid4,
  upsertMemo,
} from "@temporalio/workflow";
import type { CiMaintenanceActivities } from "#activities/maintenance/ci-maintenance.ts";
import type { StuckMaintenanceOutcome } from "#activities/maintenance/ci-maintenance-age-out.ts";
import type { CiMaintenanceHealthActivities } from "#activities/ops/ci-maintenance/ci-maintenance-health.ts";
import type { CiWorkspaceGoldenActivities } from "#activities/maintenance/ci-workspace-golden.ts";
import type { CiWorkspaceGoldenRamActivities } from "#activities/maintenance/ci-ram/ci-workspace-golden-ram.ts";
import type { CiRamPoolTrimActivities } from "#activities/maintenance/ci-ram/ci-ram-pool-trim.ts";
import {
  abandonGoldenRamSnapshot,
  initialMaintenanceState,
  nextMaintenanceCandidate,
  queuedMaintenanceAgeOut,
  recordGoldenRamSnapshot,
  recordGoldenSnapshot,
  recordMaintenanceObservation,
  type CiMaintenanceKind,
  type MaintenanceCandidate,
  type MaintenanceObservation,
  type MaintenancePolicy,
  type MaintenanceRequest,
  type MaintenanceState,
} from "#shared/ci-maintenance.ts";
import {
  clearBlockedMaintenanceStream,
  unblockAdvancedMaintenanceStreams,
} from "@shepherdjerred/ops-model/temporal/ci-maintenance-retries.ts";
import { evaluateRamPoolTrim } from "#shared/ci-ram/ci-ram-pool-trim.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

/**
 * Bounds pre-work retries, ages out requests stuck in Woodpecker's queue, and
 * rotates streams round-robin. Histories without the marker replay unbounded.
 */
const CI_MAINTENANCE_BOUNDED_PATCH = "ci-maintenance-bounded-stalls-v1";
/** Ticks also publish coordinator and golden-workspace health to Alertmanager. */
const CI_MAINTENANCE_HEALTH_PATCH = "ci-maintenance-health-alerts-v1";
/**
 * Records in the memo when the coordinator began tracking inspections, before
 * the first one is scheduled, so a coordinator whose inspections fail or never
 * finish still pages. Histories without the marker replay without the field.
 */
const CI_MAINTENANCE_INSPECTION_TRACKING_PATCH =
  "ci-maintenance-inspection-tracking-v1";
/**
 * Adds the `workspace-golden-ram` kind's activities: its candidate read, its
 * claim, and its snapshot. Executions recorded before it replay without them.
 */
export const GOLDEN_RAM_PATCH = "ci-maintenance-golden-ram-v1";
/** Withdraws the old RAM golden before a reseed to keep its 12Gi quota safe. */
export const GOLDEN_RAM_RENEWAL_PATCH = "ci-maintenance-golden-ram-renewal-v1";
/**
 * Ends every tick with the RAM pool trim check: observe liskov's RAM pool and
 * request a `zpool trim` when its drift warrants one. Executions recorded
 * before it replay without its activities.
 */
export const RAM_TRIM_PATCH = "ci-maintenance-ram-trim-v1";
/**
 * Lowers the trim drift delta above residual from 2 GiB to 256 MiB while the
 * RAM route is `full`, so an over-reservation pool reclaims new drift promptly.
 */
export const RAM_TRIM_ON_FULL_PATCH = "ci-maintenance-ram-trim-on-full-v1";
/**
 * Automatically unblocks a stream blocked on a failed source fingerprint once
 * `origin/main` advances to a new fingerprint, bounded per stream so persistent
 * faults still block for an operator. Pre-patch histories replay without it.
 */
export const AUTO_UNBLOCK_ON_NEW_FINGERPRINT_PATCH =
  "ci-maintenance-auto-unblock-fingerprint-v1";

const reads = proxyActivities<CiMaintenanceActivities>({
  taskQueue: TASK_QUEUES.REPO_AUTOMATION,
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 3, initialInterval: "10 seconds" },
});
const writes = proxyActivities<CiMaintenanceActivities>({
  taskQueue: TASK_QUEUES.REPO_AUTOMATION,
  startToCloseTimeout: "1 minute",
  // A lost POST response never authorizes another submission.
  retry: { maximumAttempts: 1 },
});
// Up to five bounded Woodpecker calls (two reads, the queue, the cancel and a
// read-back, 15 seconds each) must finish inside one attempt, so a timeout
// cannot strike after the cancel is sent.
const ageOut = proxyActivities<CiMaintenanceActivities>({
  taskQueue: TASK_QUEUES.REPO_AUTOMATION,
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 1 },
});
// The infra worker holds the CI namespace snapshot grant. The activity is
// idempotent per request, so retries resume the same snapshot.
const golden = proxyActivities<CiWorkspaceGoldenActivities>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "20 minutes",
  heartbeatTimeout: "2 minutes",
  retry: { maximumAttempts: 3, initialInterval: "30 seconds" },
});
// Bounded reads and one Alertmanager POST on the infra worker's ops slots,
// which never wait behind its serial infra automation.
// A stale inspection is confirmed by a second read a minute later, so one
// attempt can take nearly two minutes; two attempts fit the tick's five.
const health = proxyActivities<CiMaintenanceHealthActivities>({
  taskQueue: TASK_QUEUES.OPS,
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 2, initialInterval: "10 seconds" },
});
const goldenRam = proxyActivities<CiWorkspaceGoldenRamActivities>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "20 minutes",
  heartbeatTimeout: "2 minutes",
  retry: { maximumAttempts: 3, initialInterval: "30 seconds" },
});
const goldenRamReads = proxyActivities<CiWorkspaceGoldenRamActivities>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "1 minute",
  retry: { maximumAttempts: 2, initialInterval: "10 seconds" },
});
// Bounded so a claim stuck deleting delays one tick, not the coordinator.
const goldenRamClaim = proxyActivities<CiWorkspaceGoldenRamActivities>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "5 minutes",
  heartbeatTimeout: "1 minute",
  retry: { maximumAttempts: 1 },
});
// Each attempt is a route ConfigMap read or a `zpool status` and at most one
// `zpool trim` exec, all quick. The trim request reads the trim state before
// it trims, so a retry after a lost response finds its own trim running
// instead of starting another. The schedule-to-close bound keeps a missing
// infra poller from holding the tick.
const ramTrim = proxyActivities<CiRamPoolTrimActivities>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "1 minute",
  scheduleToCloseTimeout: "3 minutes",
  retry: { maximumAttempts: 2, initialInterval: "10 seconds" },
});
export const maintenanceTick = defineSignal("maintenanceTick");
export const maintenanceRetry =
  defineSignal<[{ kind: CiMaintenanceKind; requestId: string }]>(
    "maintenanceRetry",
  );
export const maintenanceConfirmAbsent = defineSignal<
  [{ requestId: string; evidence: string }]
>("maintenanceConfirmAbsent");

/** A failed snapshot stays pending and is retried next tick; other maintenance continues. */
async function selectGoldenSnapshot(state: MaintenanceState): Promise<void> {
  const pending = state.goldenSnapshot;
  if (pending === undefined || pending === null) return;
  try {
    const published = await golden.publishCiWorkspaceGoldenSnapshot(pending);
    recordGoldenSnapshot(state, published.snapshot);
  } catch {
    state.observation = "Golden workspace snapshot failed; retrying next tick";
  }
}

/**
 * Checks a request queued past its bound and cancels it only when Woodpecker's
 * queue shows it is stuck, so the next stream can run. A request that is only
 * behind a backlog keeps its place. Once a cancel is sent, confirmed or not,
 * it is recorded and never sent again; a check that fails before any cancel
 * is sent records nothing and runs again next tick.
 */
async function ageOutQueuedRequest(
  state: MaintenanceState,
  observation: MaintenanceObservation,
  policy: MaintenancePolicy,
): Promise<void> {
  if (!policy.bounded) return;
  const request = queuedMaintenanceAgeOut(state, observation);
  const checkedAt = observation.observedAt;
  if (request === undefined || checkedAt === undefined) return;
  const pipeline = String(request.pipeline);
  let result: StuckMaintenanceOutcome;
  try {
    result = await ageOut.cancelStuckCiMaintenance(request);
  } catch {
    request.lastQueueCheck = "failed";
    state.observation = `Could not check whether pipeline ${pipeline} is stuck; checking again next tick`;
    return;
  }
  request.lastQueueCheck = result.outcome;
  if (result.outcome === "canceled" || result.outcome === "uncertain")
    request.cancelRequestedAt = checkedAt;
  state.observation = {
    waiting: `Pipeline ${pipeline} has waited since ${String(request.queuedSince)} but is not stuck: ${result.detail}`,
    "not-queued": `Pipeline ${pipeline} left the queue: ${result.detail}`,
    canceled: `Canceled pipeline ${pipeline} because ${result.detail}; awaiting read-back`,
    uncertain: `Cancel of pipeline ${pipeline} is unconfirmed (${result.detail}); awaiting read-back without another cancel`,
  }[result.outcome];
}

/** An activity that the polling worker does not register yet, as during a mis-ordered rollout. */
function isUnregisteredActivity(error: unknown): boolean {
  return (
    error instanceof ActivityFailure &&
    error.cause instanceof ApplicationFailure &&
    error.cause.type === "NotFoundError"
  );
}

/** Recorded before the write activity; replay never invents another ID. */
function newMaintenanceRequest(
  candidate: MaintenanceCandidate,
  observation: MaintenanceObservation,
  policy: MaintenancePolicy,
): MaintenanceRequest {
  const request = { ...candidate, requestId: uuid4(), pipeline: null };
  return policy.bounded && observation.observedAt !== undefined
    ? { ...request, queuedSince: observation.observedAt }
    : request;
}

/** The same for the RAM golden; a claim from an earlier pool abandons it. */
async function selectGoldenRamSnapshot(state: MaintenanceState): Promise<void> {
  const pending = state.goldenRamSnapshot;
  if (pending === undefined || pending === null || !patched(GOLDEN_RAM_PATCH))
    return;
  try {
    const published =
      await goldenRam.publishCiWorkspaceGoldenRamSnapshot(pending);
    if ("abandoned" in published)
      abandonGoldenRamSnapshot(state, published.abandoned);
    else recordGoldenRamSnapshot(state, published.snapshot);
  } catch {
    state.observation =
      "RAM golden workspace snapshot failed; retrying next tick";
  }
}

/**
 * The RAM golden is seeded from the NVMe golden at the NVMe candidate's
 * verified source. A failed read only leaves the RAM kind out of this tick.
 */
async function withGoldenRamCandidate(
  state: MaintenanceState,
  candidates: readonly MaintenanceCandidate[],
): Promise<readonly MaintenanceCandidate[]> {
  const nvme = candidates.find(
    (candidate) => candidate.kind === "workspace-golden",
  );
  if (nvme === undefined || !patched(GOLDEN_RAM_PATCH)) return candidates;
  try {
    const ram = await goldenRamReads.inspectCiWorkspaceGoldenRam(nvme.source);
    return ram === null ? candidates : [...candidates, ram];
  } catch {
    state.observation =
      "RAM golden workspace inspection failed; other maintenance continues";
    return candidates;
  }
}

async function ramSeedDeferral(): Promise<string | undefined> {
  if (!patched(GOLDEN_RAM_RENEWAL_PATCH)) return undefined;
  const prepared = await goldenRamClaim.prepareCiWorkspaceGoldenRamSeed();
  return prepared.status === "deferred" ? prepared.reason : undefined;
}

/**
 * The next candidate to submit. A RAM seed first needs its claim on the live
 * pool; when that fails, the tick moves on to the other kinds, so a RAM
 * problem never holds back the NVMe golden refresh.
 */
async function submittableCandidate(
  state: MaintenanceState,
  candidates: readonly MaintenanceCandidate[],
  policy: MaintenancePolicy,
): Promise<MaintenanceCandidate | undefined> {
  const candidate = nextMaintenanceCandidate(state, candidates, policy);
  if (candidate?.kind !== "workspace-golden-ram") return candidate;
  if (patched(GOLDEN_RAM_PATCH)) {
    try {
      await goldenRamClaim.ensureCiWorkspaceGoldenRamClaim();
      const reason = await ramSeedDeferral();
      if (reason !== undefined) {
        state.observation = `RAM golden workspace seed deferred: ${reason}`;
        return nextMaintenanceCandidate(
          state,
          candidates.filter((other) => other.kind !== "workspace-golden-ram"),
          policy,
        );
      }
      return candidate;
    } catch {
      state.observation =
        "RAM golden workspace claim is not ready; other maintenance continues";
    }
  }
  return nextMaintenanceCandidate(
    state,
    candidates.filter((other) => other.kind !== "workspace-golden-ram"),
    policy,
  );
}

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * Trims liskov's RAM pool when its drift warrants it (evaluateRamPoolTrim).
 * The request is recorded before the trim activity runs; one that fails or
 * finds an operator's suspended trim is dropped again, so the next tick
 * decides afresh. Nothing here fails the tick or touches the
 * maintenance streams' state.
 */
async function trimRamPool(state: MaintenanceState): Promise<void> {
  if (!patched(RAM_TRIM_PATCH)) return;
  let evaluation: ReturnType<typeof evaluateRamPoolTrim>;
  try {
    evaluation = evaluateRamPoolTrim(
      state.ramTrim,
      await ramTrim.observeCiRamPoolTrim(),
      { trimOnFull: patched(RAM_TRIM_ON_FULL_PATCH) },
    );
  } catch (error: unknown) {
    state.ramTrimObservation = `RAM pool trim check failed (${errorMessage(error)}); other maintenance continues`;
    return;
  }
  state.ramTrim = evaluation.record;
  state.ramTrimObservation = evaluation.observation;
  const trim = evaluation.trim;
  if (trim === undefined) return;
  const previous = state.ramTrim;
  state.ramTrim = {
    poolGuid: trim.poolGuid,
    requestedAt: new Date().toISOString(),
  };
  try {
    const outcome = await ramTrim.requestCiRamPoolTrim(trim);
    if (outcome === "suspended") {
      state.ramTrim = previous;
      state.ramTrimObservation =
        "The RAM pool's zpool trim is suspended; an operator resumes or cancels it";
      return;
    }
    state.ramTrimObservation = `${evaluation.observation}; ${outcome === "started" ? "requested zpool trim" : "a zpool trim was already running"}`;
  } catch (error: unknown) {
    state.ramTrim = previous;
    state.ramTrimObservation = `RAM pool trim request failed (${errorMessage(error)}); checking again next tick`;
  }
}

export async function runCiMaintenanceTick(): Promise<void> {
  if (!patched(CI_MAINTENANCE_HEALTH_PATCH)) {
    await reads.wakeCiMaintenance();
    return;
  }
  // Health reads the coordinator's memo and the cluster rather than the
  // coordinator itself, so it still pages while the coordinator is wedged.
  const [wake, published] = await Promise.allSettled([
    reads.wakeCiMaintenance(),
    health.publishCiMaintenanceHealth(),
  ]);
  if (wake.status === "rejected") throw wake.reason;
  if (published.status === "fulfilled") return;
  // Delivery syncs the activity workers before it routes this workflow, so
  // this only covers a rollout that ran out of order.
  if (!isUnregisteredActivity(published.reason)) throw published.reason;
  log.warn("CI maintenance health activity is not registered yet; skipped");
}

/** Durable state survives schedules, worker replacement, and ambiguous writes. */
export async function runCiMaintenanceCoordinator(
  state: MaintenanceState = initialMaintenanceState(),
): Promise<never> {
  let requested = true;
  setHandler(maintenanceTick, () => {
    requested = true;
  });
  setHandler(maintenanceConfirmAbsent, ({ requestId, evidence }) => {
    const pending = state.pending;
    if (
      pending?.pipeline !== null ||
      pending.requestId !== requestId ||
      evidence.trim().length < 16
    )
      return;
    state.blocked[pending.kind] = {
      requestId,
      reason: `Operator confirmed submission absent: ${evidence.slice(0, 500)}`,
    };
    state.pending = null;
    state.observation =
      "Submission reconciled; explicit maintenanceRetry required";
    requested = true;
  });
  setHandler(maintenanceRetry, ({ kind, requestId }) => {
    // Operators bind a retry to the exact diagnosed request. A running or
    // unacknowledged submission must first be reconciled, never discarded.
    if (
      state.pending === null &&
      state.blocked[kind]?.requestId === requestId
    ) {
      clearBlockedMaintenanceStream(state, kind);
      requested = true;
    }
  });
  for (let ticks = 0; ticks < 100; ticks++) {
    await condition(() => requested);
    requested = false;
    // Durable before the inspection, which may fail or never finish, and
    // kept across continue-as-new. Workflow time is the task's recorded
    // start, so replay derives the same value.
    if (
      patched(CI_MAINTENANCE_INSPECTION_TRACKING_PATCH) &&
      state.inspectionTrackedSince === undefined
    ) {
      state.inspectionTrackedSince = new Date().toISOString();
      upsertMemo({ ciMaintenance: state });
    }
    try {
      const observation = await reads.inspectCiMaintenance(state.pending);
      const policy: MaintenancePolicy = {
        bounded: patched(CI_MAINTENANCE_BOUNDED_PATCH),
        autoUnblockOnNewFingerprint: patched(
          AUTO_UNBLOCK_ON_NEW_FINGERPRINT_PATCH,
        ),
      };
      recordMaintenanceObservation(state, observation, policy);
      await ageOutQueuedRequest(state, observation, policy);
      await selectGoldenSnapshot(state);
      await selectGoldenRamSnapshot(state);
      if (!observation.enabled || state.pending !== null || observation.busy)
        continue;
      const candidates = await withGoldenRamCandidate(
        state,
        observation.candidates,
      );
      unblockAdvancedMaintenanceStreams(state, candidates, policy);
      const candidate = await submittableCandidate(state, candidates, policy);
      if (candidate === undefined) continue;
      state.pending = newMaintenanceRequest(candidate, observation, policy);
      try {
        const receipt = await writes.submitCiMaintenance(state.pending);
        if (receipt === null) state.pending = null;
        else state.pending.pipeline = receipt;
      } catch {
        state.observation =
          "Submission outcome uncertain; retaining request ID for read-back";
      }
    } catch {
      // Read/auth/quota failure preserves all state; the next schedule may
      // retry reads but cannot repeat a pending external write.
      state.observation = "Maintenance inspection failed; no new submission";
    } finally {
      // Every tick, whatever the streams did; it never throws.
      await trimRamPool(state);
      // Describe exposes this durable snapshot without a Query handler, which
      // the repository's call-graph tracing does not support.
      upsertMemo({ ciMaintenance: state });
    }
  }
  return continueAsNew<typeof runCiMaintenanceCoordinator>(state);
}
