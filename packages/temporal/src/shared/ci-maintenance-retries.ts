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
