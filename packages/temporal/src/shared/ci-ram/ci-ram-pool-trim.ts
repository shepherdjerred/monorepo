import { livePoolGuid } from "#shared/ci-ram/ci-workspace-route.ts";

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

/** The pool the coordinator trims: liskov's RAM workspace pool. */
export const CI_RAM_POOL = "zfspv-pool-ram";
/** The only node that has it. */
export const CI_RAM_POOL_NODE = "liskov";

/**
 * Drift (the pool tmpfs's resident bytes minus the pool's allocated bytes)
 * at which the coordinator asks for a `zpool trim`.
 *
 * Drift is memory freed in ZFS that autotrim has not punched back out of the
 * sparse vdev. It counts against the pool's 13Gi memory reservation (`ramPool`
 * in ci-admission-budget.json) exactly like live data: the route publisher
 * reports `full` once the tmpfs holds the reservation. The reservation sits
 * only 0.7 GiB above the measured p90 occupancy (12.3 GiB), so drift is what
 * turns a pool at its usual size into one that routes to NVMe.
 *
 * Under small-file churn autotrim returned only ~55% of a destroyed dataset's
 * space within 32 txgs, and drift reached 2.9x the live data. An explicit
 * trim then removed ~64% of the remaining drift. At 2 GiB a trim gives back
 * at least ~1.3 GiB, more than that 0.7 GiB headroom, so one trim brings a
 * p90 pool back under its reservation. Smaller drifts are within what
 * autotrim's own minutes-long batching returns anyway, so trimming there
 * would mostly race it.
 */
export const RAM_TRIM_DRIFT_THRESHOLD_BYTES = 2 * GIB;
/**
 * Smaller drift delta above residual used while the route is already `full`
 * (tmpfs resident bytes at or above the 13Gi reservation). Waiting for a full
 * +2 GiB of additional drift while degraded leaves reclaimable pages holding
 * the pool over its reservation; 256 MiB trims promptly while avoiding a spin
 * loop once `settle` records the post-trim residual.
 */
export const RAM_TRIM_FULL_DELTA_BYTES = 256 * MIB;
/**
 * The route ConfigMap's `publishedAt` must be at most this old when the
 * activity reads it. The publisher writes it every 15 seconds, so an older
 * value means a stopped publisher whose resident and allocated bytes no
 * longer describe the pool.
 */
export const RAM_TRIM_ROUTE_MAX_AGE_MS = 5 * 60_000;

/** Whether a manual trim is running on the pool's vdev, from `zpool status -t`. */
export type RamPoolTrimStatus = "running" | "suspended" | "idle";
export type RamPoolTrimRequest = "started" | "running" | "suspended";

/** One read of the RAM pool, taken by the trim observe activity. */
export type RamPoolTrimObservation = {
  /** The activity's clock when it read the pool's trim status. */
  observedAt: string;
  /** The route ConfigMap's fields, as the publisher wrote them. */
  route: {
    state: string | undefined;
    poolGuid: string | undefined;
    residentBytes: string | undefined;
    allocBytes: string | undefined;
    /** Epoch seconds. */
    publishedAt: string | undefined;
  };
  trim: RamPoolTrimStatus;
};

/**
 * The coordinator's last trim request. Optional in the coordinator state
 * because earlier states predate it.
 */
export type RamTrimRecord = {
  /** The pool generation the trim ran on; a new GUID discards the record. */
  poolGuid: string;
  /** Workflow time when the trim was requested. */
  requestedAt: string;
  /** The activity's clock when the trim was first observed idle. */
  finishedAt?: string;
  /**
   * The drift left once the trim finished: sub-32 KiB extents no trim can
   * return, which stay until ZFS reuses them. The next trim waits for the
   * threshold on top of it. A later, lower drift lowers it, since the
   * stranded extents only ever shrink as they are reused.
   */
  residualDriftBytes?: number;
};

export type TrimSample = Required<
  Pick<RamTrimRecord, "finishedAt" | "residualDriftBytes">
>;

export type CiRamPoolTrimActivities = {
  sampleCiRamPoolTrim: (poolGuid: string) => Promise<TrimSample | null>;
  observeCiRamPoolTrim: () => Promise<RamPoolTrimObservation>;
  requestCiRamPoolTrim: (input: {
    poolGuid: string;
    driftBytes: number;
  }) => Promise<RamPoolTrimRequest>;
};

export type RamTrimEvaluation = {
  /** The record to keep, with any residual or reset applied. */
  record: RamTrimRecord | null;
  /** Set when the coordinator should request a trim on this pool. */
  trim?: { poolGuid: string; driftBytes: number };
  observation: string;
};

function wholeNumber(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d+$/u.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

const gib = (bytes: number) => `${(bytes / GIB).toFixed(2)} GiB`;

/** An older publisher has no statusAt. Leave its requests for ordinary ticks. */
export function postTrimDrift(
  route: Readonly<Record<string, string>>,
  poolGuid: string,
  idleAt: Date,
  now: Date,
): number | "waiting" | null {
  const guid = livePoolGuid({
    state: route["state"],
    poolGuid: route["poolGuid"],
  });
  const statusAt = wholeNumber(route["statusAt"]);
  const publishedAt = wholeNumber(route["publishedAt"]);
  if (
    guid !== poolGuid ||
    statusAt === undefined ||
    publishedAt === undefined ||
    statusAt > publishedAt ||
    publishedAt * 1000 > now.getTime()
  )
    return null;
  if (statusAt * 1000 <= idleAt.getTime()) return "waiting";
  const resident = wholeNumber(route["residentBytes"]);
  const alloc = wholeNumber(route["allocBytes"]);
  if (resident === undefined || alloc === undefined) return null;
  return Math.max(0, resident - alloc);
}

/** Drops a record from an earlier pool generation, as after every reboot. */
function forPool(
  record: RamTrimRecord | null | undefined,
  poolGuid: string,
): RamTrimRecord | null {
  return record?.poolGuid === poolGuid ? record : null;
}

/**
 * When the bounded post-trim sample was unavailable, the first tick that sees
 * it stopped dates the finish, and the residual is read from the first route
 * published after that, so it never captures drift from before the trim
 * ended. Returns the record and whether it is still settling.
 */
function settle(
  record: RamTrimRecord,
  observed: RamPoolTrimObservation,
  publishedAtMs: number,
  driftBytes: number,
): { record: RamTrimRecord; settling: boolean } {
  if (record.residualDriftBytes !== undefined)
    return {
      record:
        driftBytes < record.residualDriftBytes
          ? { ...record, residualDriftBytes: Math.max(0, driftBytes) }
          : record,
      settling: false,
    };
  const finishedAt = record.finishedAt ?? observed.observedAt;
  if (publishedAtMs < Date.parse(finishedAt))
    return { record: { ...record, finishedAt }, settling: true };
  return {
    record: {
      ...record,
      finishedAt,
      residualDriftBytes: Math.max(0, driftBytes),
    },
    settling: false,
  };
}

export type RamTrimEvaluationOptions = {
  /** Use `RAM_TRIM_FULL_DELTA_BYTES` instead of `RAM_TRIM_DRIFT_THRESHOLD_BYTES` while `route.state === "full"`. */
  trimOnFull?: boolean;
};

function trimDriftDelta(
  observed: RamPoolTrimObservation,
  options?: RamTrimEvaluationOptions,
): number {
  return options?.trimOnFull === true && observed.route.state === "full"
    ? RAM_TRIM_FULL_DELTA_BYTES
    : RAM_TRIM_DRIFT_THRESHOLD_BYTES;
}

/**
 * Decides whether the coordinator trims liskov's RAM pool this tick. It trims
 * only on evidence: an ONLINE pool, a fresh route, no trim already running or
 * suspended, and drift of at least the threshold above the residual the last
 * trim on this pool left. Without the residual bound a pool whose
 * unreclaimable residual alone exceeds the threshold would be trimmed every
 * tick for nothing. When `trimOnFull` is enabled and `route.state === "full"`,
 * the smaller `RAM_TRIM_FULL_DELTA_BYTES` delta applies so an over-reservation
 * pool reclaims new drift promptly instead of waiting for +2 GiB.
 */
export function evaluateRamPoolTrim(
  previous: RamTrimRecord | null | undefined,
  observed: RamPoolTrimObservation,
  options?: RamTrimEvaluationOptions,
): RamTrimEvaluation {
  const keep = previous ?? null;
  const poolGuid = livePoolGuid(observed.route);
  if (poolGuid === undefined)
    return {
      record: keep,
      observation: `RAM pool is not ONLINE (route state ${observed.route.state ?? "missing"}); no trim`,
    };
  const publishedAt = wholeNumber(observed.route.publishedAt);
  const ageMs =
    publishedAt === undefined
      ? undefined
      : Date.parse(observed.observedAt) - publishedAt * 1000;
  if (
    publishedAt === undefined ||
    ageMs === undefined ||
    Number.isNaN(ageMs) ||
    ageMs > RAM_TRIM_ROUTE_MAX_AGE_MS
  )
    return {
      record: keep,
      observation: `RAM pool route is missing publishedAt or older than ${String(RAM_TRIM_ROUTE_MAX_AGE_MS / 60_000)} minutes; no trim`,
    };
  const resident = wholeNumber(observed.route.residentBytes);
  const alloc = wholeNumber(observed.route.allocBytes);
  const current = forPool(previous, poolGuid);
  if (resident === undefined || alloc === undefined)
    return {
      record: current,
      observation:
        "RAM pool route has no resident or allocated bytes reading; no trim",
    };
  const driftBytes = resident - alloc;
  if (observed.trim === "running")
    return {
      record: current,
      observation: `A zpool trim is running on the RAM pool (drift ${gib(driftBytes)})`,
    };
  if (observed.trim === "suspended")
    return {
      record: current,
      observation:
        "The RAM pool's zpool trim is suspended; an operator resumes or cancels it",
    };
  let record = current;
  if (record !== null) {
    const settled = settle(record, observed, publishedAt * 1000, driftBytes);
    record = settled.record;
    if (settled.settling)
      return {
        record,
        observation: `RAM pool trim finished; awaiting a route published after it to record the residual drift`,
      };
  }
  const residual = record?.residualDriftBytes ?? 0;
  const needed = residual + trimDriftDelta(observed, options);
  if (driftBytes < needed)
    return {
      record,
      observation: `RAM pool drift ${gib(driftBytes)} is under the ${gib(needed)} trim threshold (residual ${gib(residual)})`,
    };
  return {
    record,
    trim: { poolGuid, driftBytes },
    observation: `RAM pool drift ${gib(driftBytes)} reached the ${gib(needed)} trim threshold (residual ${gib(residual)})`,
  };
}
