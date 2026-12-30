import type { UpstreamStory } from "@shepherdjerred/orange/server/hn-upstream/types.ts";
import type { HnMetrics } from "@shepherdjerred/orange/server/metrics.ts";
import { EvaluationError } from "./evaluator.ts";

/** Initial cross-cycle backoff after a throttled/budget-exhausted 429 response. */
export const INITIAL_THROTTLE_BACKOFF_MS = 5 * 60_000;
/** Maximum cross-cycle backoff duration during sustained budget exhaustion. */
export const MAX_THROTTLE_BACKOFF_MS = 60 * 60_000;

export function isThrottledError(error: unknown): boolean {
  return error instanceof EvaluationError && error.throttled;
}

function throttleBackoffDurationMs(consecutiveCycles: number): number {
  const exponent = Math.min(Math.max(0, consecutiveCycles - 1), 10);
  return Math.min(
    INITIAL_THROTTLE_BACKOFF_MS * 2 ** exponent,
    MAX_THROTTLE_BACKOFF_MS,
  );
}

export type ThrottleBackoff = {
  readonly isBackedOff: (atMs: number) => boolean;
  readonly isProbing: () => boolean;
  /**
   * Advances exponential backoff after throttling. Returns true only on the
   * initial transition into backoff so callers report the outage once instead
   * of spamming every cycle while the circuit stays open.
   */
  readonly engage: (atMs: number) => boolean;
  readonly reset: () => void;
};

export function createThrottleBackoff(metrics: HnMetrics): ThrottleBackoff {
  let consecutiveCycles = 0;
  let untilMs: number | null = null;

  return {
    isBackedOff: (atMs) => untilMs !== null && atMs < untilMs,
    isProbing: () => consecutiveCycles > 0,
    engage(atMs) {
      const firstEngagement = consecutiveCycles === 0;
      consecutiveCycles += 1;
      untilMs = atMs + throttleBackoffDurationMs(consecutiveCycles);
      metrics.categorizationBackoffActive.set(1);
      return firstEngagement;
    },
    reset() {
      if (consecutiveCycles === 0 && untilMs === null) return;
      consecutiveCycles = 0;
      untilMs = null;
      metrics.categorizationBackoffActive.set(0);
    },
  };
}

/**
 * Half-open probe: evaluates stories serially until one succeeds (then drains
 * the rest concurrently) or throttling re-engages after a single probe request.
 * Recovery is declared only after at least one story is evaluated and the
 * probe-and-drain pass finishes without throttling.
 */
export async function runProbeThenDrain(input: {
  readonly stories: readonly UpstreamStory[];
  readonly shouldStop: () => boolean;
  readonly processStory: (story: UpstreamStory) => Promise<void>;
  readonly drainRemaining: (stories: readonly UpstreamStory[]) => Promise<void>;
  readonly hasEvaluated: () => boolean;
  readonly isThrottled: () => boolean;
  readonly onRecovered: () => void;
}): Promise<void> {
  let nextIndex = 0;
  while (nextIndex < input.stories.length && !input.shouldStop()) {
    const story = input.stories[nextIndex];
    nextIndex += 1;
    if (story === undefined) break;
    await input.processStory(story);
    if (!input.isThrottled() && input.hasEvaluated()) {
      break;
    }
  }
  if (input.isThrottled() || !input.hasEvaluated()) return;
  await input.drainRemaining(input.stories.slice(nextIndex));
  if (!input.isThrottled()) {
    input.onRecovered();
  }
}
