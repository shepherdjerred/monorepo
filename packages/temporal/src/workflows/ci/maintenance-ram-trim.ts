import { patched, proxyActivities } from "@temporalio/workflow";
import type { CiRamPoolTrimActivities } from "#activities/maintenance/ci-ram/ci-ram-pool-trim.ts";
import type { MaintenanceState } from "#shared/ci-maintenance.ts";
import { evaluateRamPoolTrim } from "#shared/ci-ram/ci-ram-pool-trim.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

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
/** Capture the residual before the next five-minute tick can include new churn. */
export const RAM_TRIM_SAMPLE_PATCH = "ci-maintenance-ram-trim-sample-v1";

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
const ramTrimSample = proxyActivities<CiRamPoolTrimActivities>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "1 minute",
  scheduleToCloseTimeout: "1 minute",
  retry: { maximumAttempts: 1 },
});

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * Trims liskov's RAM pool when its drift warrants it (evaluateRamPoolTrim).
 * The request is recorded before the trim activity runs; one that fails or
 * finds an operator's suspended trim is dropped again, so the next tick
 * decides afresh. Nothing here fails the tick or touches the
 * maintenance streams' state.
 */
export async function trimRamPool(state: MaintenanceState): Promise<void> {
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
    return;
  }
  if (!patched(RAM_TRIM_SAMPLE_PATCH)) return;
  // A missed sample never rolls back a successful request. The ordinary
  // observation path settles it on later ticks as it did before this patch.
  try {
    const sample = await ramTrimSample.sampleCiRamPoolTrim(trim.poolGuid);
    if (sample !== null) {
      state.ramTrim = { ...state.ramTrim, ...sample };
      state.ramTrimObservation += `; post-trim residual ${String(sample.residualDriftBytes)} bytes`;
    }
  } catch (error: unknown) {
    state.ramTrimObservation += `; residual sample failed (${errorMessage(error)}); checking again next tick`;
  }
}
