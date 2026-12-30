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

const RETRIED_AFTER_WORK: ReadonlySet<string> = new Set([
  "workspace-golden-ram",
]);

function advanceCounter<K extends string>(
  state: RetryCounterState<K>,
  update: {
    counter: RetryCounterName;
    kind: K;
    maxRetries: number;
    blockedReason: string;
    retryObservation: (retries: number) => string;
    clearPreWork: () => void;
  },
): StartedFailureOutcome {
  const retries = (state[update.counter]?.[update.kind] ?? 0) + 1;
  update.clearPreWork();
  if (retries > update.maxRetries) {
    return { handled: true, blockedReason: update.blockedReason };
  }
  state[update.counter] = { ...state[update.counter], [update.kind]: retries };
  state.observation = update.retryObservation(retries);
  return { handled: true };
}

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
    return advanceCounter(state, {
      counter: "mainMovedRetries",
      kind,
      maxRetries: maxMainMovedRetries,
      blockedReason: `Pipeline ${pipeline} ended ${status} because main moved during release-please after ${maxMainMovedRetries.toString()} automatic retries; inspect before retrying`,
      retryObservation: (retries) =>
        `Pipeline ${pipeline} ended ${status} because main moved during release-please; retry ${retries.toString()} of ${maxMainMovedRetries.toString()} next tick`,
      clearPreWork,
    });
  }
  if (bounded && RETRIED_AFTER_WORK.has(kind)) {
    return advanceCounter(state, {
      counter: "workRetries",
      kind,
      maxRetries: maxRamSeedRetries,
      blockedReason: `Pipeline ${pipeline} ended ${status} after ${maxRamSeedRetries.toString()} automatic retries of the disposable ${kind} stream; inspect before retrying`,
      retryObservation: (retries) =>
        `Pipeline ${pipeline} ended ${status}; ${kind} is disposable, retry ${retries.toString()} of ${maxRamSeedRetries.toString()} next tick`,
      clearPreWork,
    });
  }
  return { handled: false };
}

export const MAX_FINGERPRINT_UNBLOCKS = 3;

const STREAM_RETRY_COUNTERS = [
  "preWorkRetries",
  "ageOuts",
  "workRetries",
  "mainMovedRetries",
] as const;

export type MaintenanceStreamCounter =
  | (typeof STREAM_RETRY_COUNTERS)[number]
  | "fingerprintUnblocks";

type StreamCounterState<K extends string> = Partial<
  Record<MaintenanceStreamCounter, Partial<Record<K, number>>>
>;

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
  for (const counter of STREAM_RETRY_COUNTERS) {
    clearStreamCount(state, counter, kind);
  }
}

function removeBlockedEntry<K extends string>(
  state: Pick<UnblockableMaintenanceState<K>, "blocked">,
  kind: K,
): void {
  const next = { ...state.blocked };
  Reflect.deleteProperty(next, kind);
  state.blocked = next;
}

export function clearBlockedMaintenanceStream<K extends string>(
  state: UnblockableMaintenanceState<K>,
  kind: K,
): void {
  removeBlockedEntry(state, kind);
  clearStreamCounts(state, kind);
  clearStreamCount(state, "fingerprintUnblocks", kind);
}

/** Auto-unblocks streams whose failed source fingerprint was superseded on `origin/main` (capped at {@link MAX_FINGERPRINT_UNBLOCKS}). */
export function unblockAdvancedMaintenanceStreams<K extends string>(
  state: UnblockableMaintenanceState<K>,
  candidates: readonly UnblockCandidate<K>[],
  policy: { bounded?: boolean; autoUnblockOnNewFingerprint?: boolean } = {},
): K[] {
  if (policy.autoUnblockOnNewFingerprint !== true) return [];
  const unblocked: K[] = [];
  for (const candidate of candidates) {
    const blocked = state.blocked[candidate.kind];
    if (
      candidate.frozen ||
      blocked?.fingerprint === undefined ||
      blocked.fingerprint === candidate.fingerprint
    ) {
      continue;
    }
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
