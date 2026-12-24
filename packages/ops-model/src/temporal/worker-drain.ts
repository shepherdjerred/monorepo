import { PROMOTION_ACTIVITY_DRAIN_MS } from "@shepherdjerred/ops-model/promotion/drain-policy.ts";

/**
 * Longest a stopping Activity worker lets running Activities finish before
 * the SDK cancels them. A maximum, not a wait: a worker whose Activities have
 * settled exits at once. Long Activities (agent turns, backups, syncs) are
 * cancelled at the end of it, so it is also the most they can delay a
 * `Recreate` rollout.
 */
const ACTIVITY_DRAIN_MS = 15_000;

/**
 * Left of the pod's termination grace once the drain ends: cancelled
 * Activities kill their subprocesses and report, then the process closes its
 * connections and flushes telemetry before the kubelet's SIGKILL.
 */
export const WORKER_CLEANUP_MS = 15_000;

/** `shutdownGraceTime` for the Activity workers of one `TEMPORAL_WORKER_ROLE`. */
export function activityDrainMs(role: string): number {
  return role === "promotion" ? PROMOTION_ACTIVITY_DRAIN_MS : ACTIVITY_DRAIN_MS;
}
