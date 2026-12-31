/**
 * What the budget ledger remembers about one limit: a routing host's app
 * limit, or one endpoint's method limit on that host. Pure bookkeeping; the
 * rules that read it are in `rate-budget.ts`.
 */

import {
  takeAnswer,
  type WindowAnswer,
  type WindowState,
  type YieldingRiotPriority,
} from "./rate-budget-window.ts";

/** Highest first: the order the limiter serves its per-class queues in. */
export const RIOT_PRIORITIES = [
  "realtime",
  "interactive",
  "backfill",
  "personal",
  "crawl",
] as const;

export type RiotPriority = (typeof RIOT_PRIORITIES)[number];

export type TrackedRiotPriority = Exclude<RiotPriority, YieldingRiotPriority>;

type YieldingState = {
  /** This class's part of the scope's `unconfirmed`. */
  unconfirmed: number;
  /** A cooldown from a 429 on this class's traffic: it holds this class alone. */
  blockedUntil: number;
  /** Set by such a 429; only this class probes, so nothing else waits on it. */
  needsProbe: boolean;
};

export type Scope = {
  windows: Map<number, WindowState>;
  /** Requests admitted whose responses have not been observed yet. */
  unconfirmed: number;
  observedAt: number | undefined;
  /** A cooldown from a 429 on tracked traffic: it holds every class. */
  blockedUntil: number;
  /** Set by a tracked 429's cooldown; cleared by the next observation. */
  needsProbe: boolean;
  yielding: Record<YieldingRiotPriority, YieldingState>;
};

export function newScope(): Scope {
  return {
    windows: new Map(),
    unconfirmed: 0,
    observedAt: undefined,
    blockedUntil: 0,
    needsProbe: false,
    yielding: { personal: newYieldingState(), crawl: newYieldingState() },
  };
}

function newYieldingState(): YieldingState {
  return { unconfirmed: 0, blockedUntil: 0, needsProbe: false };
}

/** The class itself when it is one that steps aside for tracked traffic. */
function yieldingClass(
  priority: RiotPriority,
): YieldingRiotPriority | undefined {
  return priority === "personal" || priority === "crawl" ? priority : undefined;
}

/** The part of a scope kept apart for this class, or `undefined` for a tracked one. */
function yieldingState(
  scope: Scope,
  priority: RiotPriority,
): YieldingState | undefined {
  const yielding = yieldingClass(priority);
  return yielding === undefined ? undefined : scope.yielding[yielding];
}

/** Counts one request as in flight. */
export function reserveIn(scope: Scope, priority: RiotPriority): void {
  scope.unconfirmed += 1;
  const own = yieldingState(scope, priority);
  if (own !== undefined) own.unconfirmed += 1;
}

/** Releases one request's reservation. */
export function releaseIn(scope: Scope, priority: RiotPriority): void {
  scope.unconfirmed = Math.max(0, scope.unconfirmed - 1);
  const own = yieldingState(scope, priority);
  if (own !== undefined) own.unconfirmed = Math.max(0, own.unconfirmed - 1);
}

/** Tracked requests in flight: all of them but the yielding classes'. */
export function trackedUnconfirmed(scope: Scope): number {
  return (
    scope.unconfirmed -
    scope.yielding.personal.unconfirmed -
    scope.yielding.crawl.unconfirmed
  );
}

/**
 * Requests in flight that this class's probe must wait for: any at all for a
 * yielding class, tracked ones only for a tracked class.
 */
export function inFlightBefore(scope: Scope, priority: RiotPriority): number {
  return yieldingState(scope, priority) === undefined
    ? trackedUnconfirmed(scope)
    : scope.unconfirmed;
}

/** Until when a cooldown holds this class; the past when none does. */
export function cooldownUntil(scope: Scope, priority: RiotPriority): number {
  const own = yieldingState(scope, priority);
  return Math.max(scope.blockedUntil, own?.blockedUntil ?? 0);
}

/** Starts a 429's cooldown and probe: for a yielding class, that class only. */
export function coolDown(
  scope: Scope,
  priority: RiotPriority,
  until: number,
): void {
  const state = yieldingState(scope, priority) ?? scope;
  state.blockedUntil = Math.max(state.blockedUntil, until);
  state.needsProbe = true;
}

/** Whether a 429 obliges this class to probe before trusting the counts. */
export function mustProbe(scope: Scope, priority: RiotPriority): boolean {
  return (
    scope.needsProbe || (yieldingState(scope, priority)?.needsProbe ?? false)
  );
}

/** Takes one response's window counts, attributing it to its class. */
export function learnWindows(
  scope: Scope,
  windows: WindowAnswer[],
  request: { now: number; sentAt: number; priority: RiotPriority },
): void {
  scope.observedAt = request.now;
  scope.needsProbe = false;
  scope.yielding.personal.needsProbe = false;
  scope.yielding.crawl.needsProbe = false;
  const yielding = yieldingClass(request.priority);
  for (const window of windows) {
    const previous = scope.windows.get(window.windowSeconds);
    scope.windows.set(
      window.windowSeconds,
      takeAnswer(previous, window, { ...request, yielding }),
    );
  }
}
