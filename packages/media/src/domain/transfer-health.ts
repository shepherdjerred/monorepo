import { setup, transition } from "xstate";
import { z } from "zod";

const minute = 60_000;
const firstByte = 10 * minute;
const noProgress = 30 * minute;
const maximumInterval = 2 * minute;
const day = 24 * 60 * minute;

const phase = z.enum([
  "starting",
  "queued",
  "progressing",
  "slow",
  "stalled",
  "checking",
  "paused",
  "unavailable",
  "completed",
  "missing",
  "failed",
]);
const fraction = z.number().min(0).max(1);
const milliseconds = z.int().nonnegative();
export const TransferHealthSchema = z.strictObject({
  version: z.literal(1),
  phase,
  at: milliseconds,
  highWater: fraction,
  idleMs: milliseconds,
  windowMs: milliseconds,
  windowStart: fraction,
  isolatedFailure: z.boolean(),
  replace: z.boolean(),
});
export type TransferHealth = z.infer<typeof TransferHealthSchema>;
const ObservationSchema = z.object({
  at: milliseconds,
  state: z.string(),
  progress: fraction,
  size: z.int().nonnegative(),
  isolatedFailure: z.boolean().optional(),
});
type Observation = z.infer<typeof ObservationSchema>;

const types: {
  events: {
    type: "observe";
    state: string;
    progress: number;
    complete: boolean;
    idleMs: number;
    slow: boolean;
  };
} = {
  events: {
    type: "observe",
    state: "",
    progress: 0,
    complete: false,
    idleMs: 0,
    slow: false,
  },
};

export function activelyDownloading(state: string) {
  return [
    "downloading",
    "forcedDL",
    "stalledDL",
    "metaDL",
    "forcedMetaDL",
  ].includes(state);
}

export function transferReady(sample: { state: string; progress: number }) {
  return (
    sample.progress === 1 &&
    !sample.state.startsWith("checking") &&
    ![
      "moving",
      "allocating",
      "missingFiles",
      "error",
      "unknown",
      "unavailable",
    ].includes(sample.state)
  );
}

// Temporal provides observations. No actors, wall clock, timers or effects are
// embedded in a snapshot. A completed attempt can never trigger a replacement.
const machine = setup({ types }).createMachine({
  initial: "starting",
  states: {
    starting: {},
    progressing: {},
    queued: {},
    checking: {},
    slow: {},
    paused: {},
    unavailable: {},
    stalled: {},
    missing: {},
    failed: {},
    completed: { type: "final" },
  },
  on: {
    observe: [
      {
        guard: ({ event }) => event.state === "missingFiles",
        target: ".missing",
      },
      { guard: ({ event }) => event.state === "error", target: ".failed" },
      {
        guard: ({ event }) =>
          event.state.startsWith("checking") ||
          ["moving", "allocating"].includes(event.state),
        target: ".checking",
      },
      { guard: ({ event }) => event.complete, target: ".completed" },
      { guard: ({ event }) => event.state === "queuedDL", target: ".queued" },
      {
        guard: ({ event }) => ["pausedDL", "stoppedDL"].includes(event.state),
        target: ".paused",
      },
      {
        guard: ({ event }) => !activelyDownloading(event.state),
        target: ".unavailable",
      },
      {
        guard: ({ event }) =>
          event.idleMs >= (event.progress > 0 ? noProgress : firstByte),
        target: ".stalled",
      },
      { guard: ({ event }) => event.progress === 0, target: ".starting" },
      { guard: ({ event }) => event.slow, target: ".slow" },
      { target: ".progressing" },
    ],
  },
});

function activeInterval(
  previous: TransferHealth | null,
  at: number,
  state: string,
) {
  if (
    previous === null ||
    !activelyDownloading(state) ||
    at - previous.at > maximumInterval
  )
    return 0;
  return ["starting", "progressing", "slow", "stalled"].includes(previous.phase)
    ? at - previous.at
    : 0;
}

function confirmedFailure(
  previous: TransferHealth | null,
  current: TransferHealth["phase"],
  sample: Observation,
) {
  return (
    sample.isolatedFailure === true &&
    previous?.isolatedFailure === true &&
    previous.phase === current &&
    ["missing", "failed"].includes(current) &&
    sample.at - previous.at >= minute &&
    sample.at - previous.at <= maximumInterval
  );
}

function windowProgress(
  previous: TransferHealth | null,
  delta: number,
  highWater: number,
) {
  const windowStart = previous?.windowStart ?? highWater;
  const windowMs = (previous?.windowMs ?? 0) + delta;
  return {
    slow:
      windowMs >= noProgress
        ? (highWater - windowStart) * day < (1 - highWater) * windowMs
        : previous?.phase === "slow",
    windowMs: windowMs >= noProgress ? 0 : windowMs,
    windowStart: windowMs >= noProgress ? highWater : windowStart,
  };
}

export function observeTransfer(
  previous: TransferHealth | null,
  observation: Observation,
): TransferHealth {
  const { at, state, progress } = ObservationSchema.parse(observation);
  if (
    previous !== null &&
    (previous.at >= at || previous.phase === "completed")
  )
    return previous;
  // Count only intervals bounded by two eligible observations. Neither a
  // worker outage nor an operator pause is evidence against a source.
  const delta = activeInterval(previous, at, state);
  const priorHigh = previous?.highWater ?? 0;
  const highWater = Math.max(progress, priorHigh);
  const idleMs = highWater > priorHigh ? 0 : (previous?.idleMs ?? 0) + delta;
  const { slow, windowMs, windowStart } = windowProgress(
    previous,
    delta,
    highWater,
  );
  const snapshot = machine.resolveState({
    value: previous?.phase ?? "starting",
    context: {},
  });
  const [next] = transition(machine, snapshot, {
    type: "observe",
    state,
    progress: highWater,
    complete: transferReady(observation),
    idleMs,
    slow,
  });
  const current = next.value;
  return {
    version: 1,
    at,
    phase: current,
    highWater,
    idleMs,
    windowMs,
    windowStart,
    isolatedFailure: observation.isolatedFailure === true,
    replace:
      current === "stalled" || confirmedFailure(previous, current, observation),
  };
}
