type RetryCounterName = "workRetries" | "mainMovedRetries";

type RetryCounterState<K extends string> = {
  workRetries?: Partial<Record<K, number>>;
  mainMovedRetries?: Partial<Record<K, number>>;
  observation: string;
};

type StartedFailureContext<K extends string> = {
  kind: K;
  pipeline: string;
  status: string;
  bounded: boolean;
  mainMoved: boolean;
  maxMainMovedRetries: number;
  maxRamSeedRetries: number;
  clearPreWork: () => void;
};

type StartedFailureOutcome =
  | { handled: false }
  | { handled: true; blockedReason?: string };

/** Streams whose started-work failures retry, bounded, before they block. */
const RETRIED_AFTER_WORK: ReadonlySet<string> = new Set([
  "workspace-golden-ram",
]);

type CounterUpdate<K extends string> = {
  counter: RetryCounterName;
  kind: K;
  maxRetries: number;
  blockedReason: string;
  retryObservation: (retries: number) => string;
  clearPreWork: () => void;
};

function advanceCounter<K extends string>(
  state: RetryCounterState<K>,
  update: CounterUpdate<K>,
): string | undefined {
  const {
    counter,
    kind,
    maxRetries,
    blockedReason,
    retryObservation,
    clearPreWork,
  } = update;
  const retries = (state[counter]?.[kind] ?? 0) + 1;
  clearPreWork();
  if (retries > maxRetries) {
    return blockedReason;
  }
  state[counter] = { ...state[counter], [kind]: retries };
  state.observation = retryObservation(retries);
  return undefined;
}

/**
 * Handles started-work failures that retry automatically before blocking:
 * - `release-notes` failing closed because another commit moved `main` mid-run.
 * - disposable streams (such as the RAM golden seed) under bounded retry policy.
 */
export function settleStartedFailure<K extends string>(
  state: RetryCounterState<K>,
  context: StartedFailureContext<K>,
): StartedFailureOutcome {
  const {
    kind,
    pipeline,
    status,
    bounded,
    mainMoved,
    maxMainMovedRetries,
    maxRamSeedRetries,
    clearPreWork,
  } = context;
  if (kind === "release-notes" && mainMoved) {
    if (!bounded) {
      state.observation = `Pipeline ${pipeline} ended ${status} because main moved during release-please; retrying next tick`;
      return { handled: true };
    }
    const blockedReason = advanceCounter(state, {
      counter: "mainMovedRetries",
      kind,
      maxRetries: maxMainMovedRetries,
      blockedReason: `Pipeline ${pipeline} ended ${status} because main moved during release-please after ${maxMainMovedRetries.toString()} automatic retries; inspect before retrying`,
      retryObservation: (retries) =>
        `Pipeline ${pipeline} ended ${status} because main moved during release-please; retry ${retries.toString()} of ${maxMainMovedRetries.toString()} next tick`,
      clearPreWork,
    });
    return blockedReason === undefined
      ? { handled: true }
      : { handled: true, blockedReason };
  }
  if (bounded && RETRIED_AFTER_WORK.has(kind)) {
    const blockedReason = advanceCounter(state, {
      counter: "workRetries",
      kind,
      maxRetries: maxRamSeedRetries,
      blockedReason: `Pipeline ${pipeline} ended ${status} after ${maxRamSeedRetries.toString()} automatic retries of the disposable ${kind} stream; inspect before retrying`,
      retryObservation: (retries) =>
        `Pipeline ${pipeline} ended ${status}; ${kind} is disposable, retry ${retries.toString()} of ${maxRamSeedRetries.toString()} next tick`,
      clearPreWork,
    });
    return blockedReason === undefined
      ? { handled: true }
      : { handled: true, blockedReason };
  }
  return { handled: false };
}

/**
 * Automatic unblocks for a blocked maintenance stream when `origin/main`
 * advances to a new source fingerprint after a failure. Three consecutive
 * failed fingerprints still leave the stream blocked for an operator so a
 * persistent builder or registry fault cannot infinite-loop across merges.
 */
export const MAX_FINGERPRINT_UNBLOCKS = 3;

export type MaintenanceStreamCounter =
  | "preWorkRetries"
  | "ageOuts"
  | "workRetries"
  | "mainMovedRetries"
  | "fingerprintUnblocks";

type StreamCounterState<K extends string> = {
  preWorkRetries?: Partial<Record<K, number>>;
  ageOuts?: Partial<Record<K, number>>;
  workRetries?: Partial<Record<K, number>>;
  mainMovedRetries?: Partial<Record<K, number>>;
  fingerprintUnblocks?: Partial<Record<K, number>>;
};

type UnblockableMaintenanceState<K extends string> = StreamCounterState<K> & {
  completed: Partial<Record<K, string>>;
  blocked: Partial<
    Record<K, { requestId: string; reason: string; fingerprint?: string }>
  >;
  observation: string;
};

type UnblockCandidate<K extends string> = {
  kind: K;
  source?: string;
  fingerprint: string;
  frozen: boolean;
};

export function clearStreamCount<K extends string>(
  state: StreamCounterState<K>,
  counter: MaintenanceStreamCounter,
  kind: K,
): void {
  const counts = state[counter];
  if (counts?.[kind] === undefined) return;
  const next = { ...counts };
  Reflect.deleteProperty(next, kind);
  state[counter] = next;
}

export function clearStreamCounts<K extends string>(
  state: StreamCounterState<K>,
  kind: K,
): void {
  clearStreamCount(state, "preWorkRetries", kind);
  clearStreamCount(state, "ageOuts", kind);
  clearStreamCount(state, "workRetries", kind);
  clearStreamCount(state, "mainMovedRetries", kind);
}

function removeBlockedEntry<K extends string>(
  state: Pick<UnblockableMaintenanceState<K>, "blocked">,
  kind: K,
): void {
  const next = { ...state.blocked };
  Reflect.deleteProperty(next, kind);
  state.blocked = next;
}

/** Manual operator retry clears the block and restores the auto-unblock budget. */
export function clearBlockedMaintenanceStream<K extends string>(
  state: UnblockableMaintenanceState<K>,
  kind: K,
): void {
  removeBlockedEntry(state, kind);
  clearStreamCounts(state, kind);
  clearStreamCount(state, "fingerprintUnblocks", kind);
}

/**
 * Unblocks streams whose failed source fingerprint has been superseded on
 * `origin/main` by a newer candidate fingerprint, bounded by
 * {@link MAX_FINGERPRINT_UNBLOCKS} consecutive unblocks so a genuinely broken
 * stream cannot infinite-loop across merges. Blocks without a recorded
 * fingerprint (such as operator-confirmed-absent reconciliations or legacy
 * entries) and frozen candidates are never unblocked automatically.
 */
export function unblockAdvancedMaintenanceStreams<K extends string>(
  state: UnblockableMaintenanceState<K>,
  candidates: readonly UnblockCandidate<K>[],
  policy: { bounded?: boolean; autoUnblockOnNewFingerprint?: boolean } = {},
): K[] {
  if (policy.autoUnblockOnNewFingerprint !== true) return [];
  const unblocked: K[] = [];
  for (const candidate of candidates) {
    if (candidate.frozen) continue;
    const blocked = state.blocked[candidate.kind];
    if (blocked?.fingerprint === undefined) continue;
    if (blocked.fingerprint === candidate.fingerprint) continue;
    if (state.completed[candidate.kind] === candidate.fingerprint) {
      clearBlockedMaintenanceStream(state, candidate.kind);
      state.observation = `Unblocked ${candidate.kind}; source fingerprint returned to completed ${candidate.fingerprint.slice(0, 12)}`;
      unblocked.push(candidate.kind);
      continue;
    }
    const retries = (state.fingerprintUnblocks?.[candidate.kind] ?? 0) + 1;
    if (retries > MAX_FINGERPRINT_UNBLOCKS) continue;
    removeBlockedEntry(state, candidate.kind);
    clearStreamCounts(state, candidate.kind);
    state.fingerprintUnblocks = {
      ...state.fingerprintUnblocks,
      [candidate.kind]: retries,
    };
    state.observation = `Unblocked ${candidate.kind} after source fingerprint advanced past failed ${blocked.fingerprint.slice(0, 12)}; automatic retry ${retries.toString()} of ${MAX_FINGERPRINT_UNBLOCKS.toString()}`;
    unblocked.push(candidate.kind);
  }
  return unblocked;
}
