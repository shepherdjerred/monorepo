import { z } from "zod";
import type { RamTrimRecord } from "#shared/ci-ram/ci-ram-pool-trim.ts";
import {
  clearStreamCount,
  clearStreamCounts,
  settleStartedFailure,
} from "@shepherdjerred/ops-model/temporal/ci-maintenance-retries.ts";

export const CI_MAINTENANCE_ID = "ci-maintenance-coordinator";
export const CI_MAINTENANCE_KINDS = [
  "release-notes",
  "ci-images",
  "workspace-seeds",
  "workspace-golden",
  "workspace-golden-ram",
] as const;
export const CiMaintenanceKindSchema = z.enum(CI_MAINTENANCE_KINDS);
export type CiMaintenanceKind = z.infer<typeof CiMaintenanceKindSchema>;
/**
 * Automatic retries for a stream whose pipelines end before any command
 * starts (a config-extension or forge blip). Each retry spans two schedule
 * ticks, one to read the ending and one to resubmit, so six retries ride out
 * about an hour of such failures before the stream blocks for an operator.
 */
export const MAX_PRE_WORK_RETRIES = 6;
/**
 * Automatic retries for a RAM golden seed that started work and failed. Its
 * claim is disposable, and its expected failures pass: a reboot in the
 * middle of a seed, the RAM pool filling while verifies write beside it, or
 * long-lived clones holding an older snapshot inside the claim's quota. As
 * with pre-work errors, six retries ride out about an hour before the stream
 * blocks for an operator.
 */
export const MAX_RAM_SEED_RETRIES = 6;
/**
 * Automatic retries for a `release-notes` run that failed closed because
 * another commit landed on `main` during `release-please`. Each retry runs on
 * the newer verified `main` SHA; six consecutive races still block so a broken
 * loop never spins silently forever.
 */
export const MAX_MAIN_MOVED_RETRIES = 6;
/**
 * How long a submitted request waits in Woodpecker's queue before the
 * coordinator checks whether it is stuck. Healthy maintenance runs have waited
 * up to 49 minutes for an agent. Past this bound a request is canceled only
 * with evidence that it cannot run (newer work in its agent pool runs ahead of
 * it, or nothing in its pool runs at all); a request that is merely behind a
 * long backlog keeps its place, and the stalled-request alert reports it.
 */
export const QUEUED_AGE_OUT_MS = 2 * 60 * 60_000;
/**
 * Consecutive stuck age-outs per stream before it blocks: three cancels with
 * evidence that the request could not run (six hours) point at its agent pool
 * or labels, which resubmission cannot fix.
 */
export const MAX_QUEUED_AGE_OUTS = 3;
export type MaintenanceCandidate = {
  kind: CiMaintenanceKind;
  source: string;
  fingerprint: string;
  frozen: boolean;
};

export type GoldenRamSeedPreparation =
  | { status: "ready"; deleted: string[] }
  | { status: "deferred"; reason: string; retainedSelection?: true };

export type GoldenRamSeedPreflight = {
  fingerprint: string;
  allowDeferral: boolean;
  refreshDue: boolean;
};

/**
 * The latest stuck-or-slow check of a request queued past
 * {@link QUEUED_AGE_OUT_MS}: `waiting` means older work in its agent pool is
 * ahead of it, `failed` means the check could not run.
 */
export type QueueCheck =
  | "waiting"
  | "not-queued"
  | "canceled"
  | "uncertain"
  | "failed";
export type MaintenanceRequest = MaintenanceCandidate & {
  requestId: string;
  pipeline: number | null;
  /**
   * When the request was submitted. A request submitted by an earlier
   * coordinator starts its clock when it is first seen queued.
   */
  queuedSince?: string;
  /** When an agent first took the request; it has then left the queue. */
  startedAt?: string;
  /**
   * When an age-out cancel was sent or could not be confirmed. Once set, the
   * coordinator never sends another cancel for this request.
   */
  cancelRequestedAt?: string;
  /** The latest age-out check, which tells a backlog from a stuck request. */
  lastQueueCheck?: QueueCheck;
};
export type BlockedMaintenanceStream = {
  requestId: string;
  reason: string;
  blockedAt?: string;
  /**
   * Source fingerprint of the request whose failure blocked this stream. When
   * `origin/main` advances to a different fingerprint, the coordinator may
   * automatically unblock up to {@link MAX_FINGERPRINT_UNBLOCKS} times.
   */
  fingerprint?: string;
};
export type MaintenanceState = {
  completed: Partial<Record<CiMaintenanceKind, string>>;
  blocked: Partial<Record<CiMaintenanceKind, BlockedMaintenanceStream>>;
  pending: MaintenanceRequest | null;
  /**
   * A golden refresh that succeeded but whose claim is not yet snapshotted and
   * selected. Optional because earlier coordinator states predate it.
   */
  goldenSnapshot?: MaintenanceRequest | null;
  /**
   * The same for the RAM pool's golden claim, which its own kind seeds from
   * the NVMe golden. Optional because earlier coordinator states predate it.
   */
  goldenRamSnapshot?: MaintenanceRequest | null;
  /** One chance to drain in place per renewal, even if the NVMe source advances. */
  ramSeedYieldedPoolGuid?: string;
  /**
   * Consecutive pre-work endings per stream since its last success or block.
   * Optional because earlier coordinator states predate it.
   */
  preWorkRetries?: Partial<Record<CiMaintenanceKind, number>>;
  /**
   * Consecutive started-work failures per retried stream (the RAM golden
   * seed) since its last success or block. Optional because earlier
   * coordinator states predate it.
   */
  workRetries?: Partial<Record<CiMaintenanceKind, number>>;
  /**
   * Consecutive benign `main`-moved races during `release-please` since the
   * stream's last success or block. Optional because earlier coordinator
   * states predate it.
   */
  mainMovedRetries?: Partial<Record<CiMaintenanceKind, number>>;
  /**
   * Consecutive stuck age-outs per stream since one of its requests last left
   * the queue. Optional because earlier coordinator states predate it.
   */
  ageOuts?: Partial<Record<CiMaintenanceKind, number>>;
  /**
   * Consecutive automatic unblocks on advancing source fingerprints per stream
   * since its last success or manual operator retry. Optional because earlier
   * coordinator states predate it.
   */
  fingerprintUnblocks?: Partial<Record<CiMaintenanceKind, number>>;
  /**
   * When an inspection last succeeded. A coordinator whose inspections keep
   * failing, or whose workflow task is stuck, stops advancing it.
   */
  inspectedAt?: string;
  /**
   * When the coordinator first ran a tick with inspection tracking, set
   * whether or not that inspection succeeded. Without `inspectedAt`, it dates
   * a coordinator that has never completed an inspection. Optional because
   * earlier coordinator states predate it.
   */
  inspectionTrackedSince?: string;
  /**
   * The last `zpool trim` the coordinator requested on liskov's RAM pool, and
   * the residual drift it left. Optional because earlier coordinator states
   * predate it.
   */
  ramTrim?: RamTrimRecord | null;
  /**
   * The RAM pool trim check's latest outcome. Kept apart from `observation`,
   * the maintenance streams' status, so neither hides the other. Optional
   * because earlier coordinator states predate it.
   */
  ramTrimObservation?: string;
  lastKind: CiMaintenanceKind;
  observation: string;
};
/**
 * Behavior selected by the coordinator's patch markers. Histories recorded
 * before a marker replay with its flag off, preserving the original behavior.
 */
export type MaintenancePolicy = {
  bounded: boolean;
  autoUnblockOnNewFingerprint?: boolean;
};
const LEGACY_POLICY: MaintenancePolicy = { bounded: false };
export const initialMaintenanceState = (): MaintenanceState => ({
  completed: {},
  blocked: {},
  pending: null,
  lastKind: "ci-images",
  observation: "starting",
});
export type MaintenanceObservation = {
  enabled: boolean;
  candidates: MaintenanceCandidate[];
  pending: {
    number: number;
    status: string;
    source: string;
    deferred?: boolean;
    startedWork?: boolean;
    mainMoved?: boolean;
  } | null;
  busy: boolean;
  observedAt?: string;
};
type MaintenanceReceipt = NonNullable<MaintenanceObservation["pending"]>;
/** A pending request's terminal receipt, as one tick observed it. */
type Settlement = {
  request: MaintenanceRequest;
  receipt: MaintenanceReceipt;
  observed: MaintenanceObservation;
  policy: MaintenancePolicy;
};

export function isActiveMaintenanceStatus(status: string): boolean {
  return ["created", "pending", "running", "blocked"].includes(status);
}

/** Waiting for an agent: no agent has taken the pipeline and no command ran. */
function isQueuedMaintenanceReceipt(receipt: MaintenanceReceipt) {
  return (
    (receipt.status === "created" || receipt.status === "pending") &&
    receipt.startedWork === false
  );
}

const pendingPublish = (request: MaintenanceRequest | null | undefined) =>
  request !== undefined && request !== null;

/** Records the selected golden snapshot; the refresh is then complete. */
export function recordGoldenSnapshot(
  state: MaintenanceState,
  snapshot: string,
): void {
  const request = state.goldenSnapshot;
  if (request === undefined || request === null) return;
  state.completed[request.kind] = request.fingerprint;
  state.goldenSnapshot = null;
  state.observation = `Selected golden workspace snapshot ${snapshot}`;
}

/** Records the selected RAM golden snapshot; the seed is then complete. */
export function recordGoldenRamSnapshot(
  state: MaintenanceState,
  snapshot: string,
): void {
  const request = state.goldenRamSnapshot;
  if (request === undefined || request === null) return;
  state.completed[request.kind] = request.fingerprint;
  state.goldenRamSnapshot = null;
  state.observation = `Selected RAM golden workspace snapshot ${snapshot}`;
}

/**
 * Drops a RAM golden publish whose claim no longer belongs to the live pool
 * (it was recreated, so the seeded dataset is gone). The kind is not
 * completed, so the next tick seeds the new pool.
 */
export function abandonGoldenRamSnapshot(
  state: MaintenanceState,
  reason: string,
): void {
  if (!pendingPublish(state.goldenRamSnapshot)) return;
  state.goldenRamSnapshot = null;
  state.observation = `RAM golden workspace snapshot abandoned: ${reason}`;
}

/** Round-robin position after the last settled stream, which goes last. */
function rotationRank(kind: CiMaintenanceKind, lastKind: CiMaintenanceKind) {
  const count = CI_MAINTENANCE_KINDS.length;
  return (
    (CI_MAINTENANCE_KINDS.indexOf(kind) -
      CI_MAINTENANCE_KINDS.indexOf(lastKind) +
      count -
      1) %
    count
  );
}

export function nextMaintenanceCandidate(
  state: MaintenanceState,
  candidates: readonly MaintenanceCandidate[],
  policy: MaintenancePolicy = LEGACY_POLICY,
) {
  // Bounded coordinators rotate through every stream so one that keeps
  // settling without work (an aged-out request) cannot starve a third.
  const rank = (kind: CiMaintenanceKind) =>
    policy.bounded
      ? rotationRank(kind, state.lastKind)
      : Number(kind === state.lastKind);
  const ordered = [...candidates].sort((a, b) => rank(a.kind) - rank(b.kind));
  return ordered.find(
    (candidate) =>
      !candidate.frozen &&
      // Publishing again before the last refresh is snapshotted would
      // snapshot a claim being rewritten.
      !(
        candidate.kind === "workspace-golden" &&
        pendingPublish(state.goldenSnapshot)
      ) &&
      // The RAM seed copies the NVMe golden claim, which holds a tree newer
      // than its selected snapshot until that publish completes.
      !(
        candidate.kind === "workspace-golden-ram" &&
        (pendingPublish(state.goldenRamSnapshot) ||
          pendingPublish(state.goldenSnapshot))
      ) &&
      state.blocked[candidate.kind] === undefined &&
      state.completed[candidate.kind] !== candidate.fingerprint,
  );
}

/** The coordinator's own age-out settled: count it, and block a stream that keeps getting stuck. */
function recordAgeOut(state: MaintenanceState, settlement: Settlement): void {
  const { request, receipt } = settlement;
  const pipeline = receipt.number.toString();
  const ageOuts = (state.ageOuts?.[request.kind] ?? 0) + 1;
  if (ageOuts >= MAX_QUEUED_AGE_OUTS) {
    clearStreamCounts(state, request.kind);
    blockStream(
      state,
      settlement,
      `Pipeline ${pipeline} was aged out of the queue ${ageOuts.toString()} times in a row with evidence it could not run; check its agent pool and labels before retrying`,
    );
    return;
  }
  state.ageOuts = { ...state.ageOuts, [request.kind]: ageOuts };
  state.observation = `Aged out pipeline ${pipeline} after it got stuck in the queue (${ageOuts.toString()} of ${MAX_QUEUED_AGE_OUTS.toString()}); rotating to the next stream`;
}

function blockStream(
  state: MaintenanceState,
  { request, observed, policy }: Settlement,
  reason: string,
): void {
  state.blocked[request.kind] = {
    requestId: request.requestId,
    reason,
    ...(observed.observedAt === undefined
      ? {}
      : { blockedAt: observed.observedAt }),
    ...(policy.autoUnblockOnNewFingerprint === true
      ? { fingerprint: request.fingerprint }
      : {}),
  };
  state.observation = reason;
}

/** An age-out settles; a transient pre-work error retries a bounded number of times. */
function recordPreWorkEnding(
  state: MaintenanceState,
  settlement: Settlement,
): void {
  const { request, receipt, policy } = settlement;
  const pipeline = receipt.number.toString();
  if (!policy.bounded) {
    state.observation = `Pipeline ${pipeline} ended ${receipt.status} before starting work; retrying next tick`;
    return;
  }
  if (
    request.cancelRequestedAt !== undefined &&
    (receipt.status === "canceled" || receipt.status === "killed")
  ) {
    // The coordinator's own age-out, not a pipeline fault.
    recordAgeOut(state, settlement);
    return;
  }
  const retries = (state.preWorkRetries?.[request.kind] ?? 0) + 1;
  if (retries > MAX_PRE_WORK_RETRIES) {
    clearStreamCount(state, "preWorkRetries", request.kind);
    blockStream(
      state,
      settlement,
      `Pipeline ${pipeline} ended ${receipt.status} before starting work after ${MAX_PRE_WORK_RETRIES.toString()} automatic retries; inspect before retrying`,
    );
    return;
  }
  state.preWorkRetries = { ...state.preWorkRetries, [request.kind]: retries };
  state.observation = `Pipeline ${pipeline} ended ${receipt.status} before starting work; retry ${retries.toString()} of ${MAX_PRE_WORK_RETRIES.toString()} next tick`;
}

function recordSucceededReceipt(
  state: MaintenanceState,
  { request, receipt, policy }: Settlement,
): void {
  if (receipt.deferred === true) {
    state.observation =
      "Candidate deferred while a human reviews the existing PR";
  } else if (request.kind === "workspace-golden") {
    // Completed only once the refreshed claim is snapshotted and selected.
    state.goldenSnapshot = request;
    state.observation = `Snapshotting the golden workspace at ${request.source}`;
  } else if (request.kind === "workspace-golden-ram") {
    state.goldenRamSnapshot = request;
    state.observation = `Snapshotting the RAM golden workspace seeded from ${request.fingerprint}`;
  } else {
    state.completed[request.kind] = request.fingerprint;
    state.observation = `Completed ${request.kind} at ${request.source}`;
  }
  if (!policy.bounded) return;
  clearStreamCounts(state, request.kind);
  if (receipt.deferred !== true) {
    clearStreamCount(state, "fingerprintUnblocks", request.kind);
  }
}

function recordSettledReceipt(
  state: MaintenanceState,
  settlement: Settlement,
): void {
  const { request, receipt, policy } = settlement;
  if (receipt.source !== request.source) {
    // Woodpecker resolves main during POST. The extension emits no maintenance
    // work when the expected source moved, so retry selection on the next tick.
    state.observation =
      "Main advanced before dispatch; awaiting its verification";
    return;
  }
  if (receipt.status === "success") {
    recordSucceededReceipt(state, settlement);
    return;
  }
  if (receipt.startedWork === false) {
    recordPreWorkEnding(state, settlement);
    return;
  }
  const retried = settleStartedFailure(state, {
    kind: request.kind,
    pipeline: receipt.number.toString(),
    status: receipt.status,
    bounded: policy.bounded,
    mainMoved: receipt.mainMoved === true,
    maxMainMovedRetries: MAX_MAIN_MOVED_RETRIES,
    maxRamSeedRetries: MAX_RAM_SEED_RETRIES,
    clearPreWork: () => {
      clearStreamCount(state, "preWorkRetries", request.kind);
    },
  });
  if (retried.handled) {
    if (retried.blockedReason !== undefined) {
      clearStreamCounts(state, request.kind);
      blockStream(state, settlement, retried.blockedReason);
    }
    return;
  }
  if (policy.bounded) clearStreamCounts(state, request.kind);
  blockStream(
    state,
    settlement,
    `Pipeline ${receipt.number.toString()} ended ${receipt.status}; inspect before retrying`,
  );
}

/** A queued request keeps its clock; one an agent took resets its stream's age-outs. */
function recordQueuePosition(
  state: MaintenanceState,
  request: MaintenanceRequest,
  receipt: MaintenanceReceipt,
  observedAt: string,
): void {
  if (isQueuedMaintenanceReceipt(receipt)) {
    request.queuedSince ??= observedAt;
    return;
  }
  request.startedAt ??= observedAt;
  clearStreamCount(state, "ageOuts", request.kind);
}

export function recordMaintenanceObservation(
  state: MaintenanceState,
  observed: MaintenanceObservation,
  policy: MaintenancePolicy = LEGACY_POLICY,
): void {
  const observedAt = policy.bounded ? observed.observedAt : undefined;
  // Only a successful inspection reaches here, so a stale value means the
  // coordinator has stopped inspecting.
  if (observedAt !== undefined) state.inspectedAt = observedAt;
  const request = state.pending;
  if (request === null) return;
  const receipt = observed.pending;
  if (receipt === null) {
    // Starts the clock the stalled-request alert reads.
    if (observedAt !== undefined) request.queuedSince ??= observedAt;
    state.observation =
      "Submission has no receipt; operator reconciliation required";
    return;
  }
  request.pipeline = receipt.number;
  if (isActiveMaintenanceStatus(receipt.status)) {
    if (observedAt !== undefined)
      recordQueuePosition(state, request, receipt, observedAt);
    state.observation = `Pipeline ${receipt.number.toString()} is ${receipt.status}`;
    return;
  }
  recordSettledReceipt(state, { request, receipt, observed, policy });
  state.lastKind = request.kind;
  state.pending = null;
}

/**
 * The pending request that has waited in Woodpecker's queue past
 * {@link QUEUED_AGE_OUT_MS} without starting, and so is due for a check that
 * it is stuck rather than slow. A request whose cancel was already sent or
 * left uncertain is never returned again.
 */
export function queuedMaintenanceAgeOut(
  state: MaintenanceState,
  observed: MaintenanceObservation,
): MaintenanceRequest | undefined {
  const request = state.pending;
  const receipt = observed.pending;
  if (request === null || receipt === null) return undefined;
  if (
    request.pipeline !== receipt.number ||
    request.queuedSince === undefined ||
    request.cancelRequestedAt !== undefined ||
    observed.observedAt === undefined ||
    !isQueuedMaintenanceReceipt(receipt)
  )
    return undefined;
  const waited =
    Date.parse(observed.observedAt) - Date.parse(request.queuedSince);
  return waited >= QUEUED_AGE_OUT_MS ? request : undefined;
}
