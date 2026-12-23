export type LimitDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly retryAfterSeconds: number };

export type HnProxyRateLimiterOptions = {
  readonly now?: () => number;
  readonly loginMaxAttempts?: number;
  readonly loginWindowMs?: number;
  readonly userWritePerMin?: number;
  readonly userWritePerHour?: number;
  readonly globalMaxConcurrency?: number;
  readonly globalTokensPerMin?: number;
  readonly circuitFailureThreshold?: number;
  readonly circuitCooldownMs?: number;
};

export type HnProxyRateLimiter = {
  readonly checkLoginAttempt: (clientIp: string) => LimitDecision;
  readonly checkUserWrite: (accountKey: string) => LimitDecision;
  readonly checkCircuit: () => LimitDecision;
  readonly consumeGlobalToken: () => LimitDecision;
  readonly withGlobalSlot: <T>(work: () => Promise<T>) => Promise<T>;
  readonly recordSuccess: () => void;
  readonly recordUpstreamFailure: () => void;
  readonly releaseHalfOpenProbe: () => void;
  readonly isCircuitOpen: () => boolean;
};

const DEFAULT_LOGIN_MAX_ATTEMPTS = 5;
const DEFAULT_LOGIN_WINDOW_MS = 15 * 60_000;
const DEFAULT_USER_WRITE_PER_MIN = 20;
const DEFAULT_USER_WRITE_PER_HOUR = 200;
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DEFAULT_GLOBAL_MAX_CONCURRENCY = 2;
const DEFAULT_GLOBAL_TOKENS_PER_MIN = 60;
const DEFAULT_CIRCUIT_FAILURE_THRESHOLD = 3;
const DEFAULT_CIRCUIT_COOLDOWN_MS = 60_000;
const MAX_TRACKED_KEYS = 10_000;

function pruneWindow(
  timestamps: readonly number[],
  cutoffMs: number,
): number[] {
  const kept: number[] = [];
  for (const ts of timestamps) {
    if (ts > cutoffMs) {
      kept.push(ts);
    }
  }
  return kept;
}

function secondsUntilAvailable(
  oldestTimestampMs: number,
  windowMs: number,
  nowMs: number,
): number {
  const remainingMs = oldestTimestampMs + windowMs - nowMs;
  return Math.max(1, Math.ceil(remainingMs / 1000));
}

function pruneMapIfOversized(
  store: Map<string, number[]>,
  cutoffMs: number,
): void {
  if (store.size <= MAX_TRACKED_KEYS) {
    return;
  }
  for (const [key, timestamps] of store) {
    const fresh = pruneWindow(timestamps, cutoffMs);
    if (fresh.length === 0) {
      store.delete(key);
    } else {
      store.set(key, fresh);
    }
  }
}

export function createHnProxyRateLimiter(
  options: HnProxyRateLimiterOptions = {},
): HnProxyRateLimiter {
  const now = options.now ?? (() => Date.now());
  const loginMaxAttempts =
    options.loginMaxAttempts ?? DEFAULT_LOGIN_MAX_ATTEMPTS;
  const loginWindowMs = options.loginWindowMs ?? DEFAULT_LOGIN_WINDOW_MS;
  const userWritePerMin = options.userWritePerMin ?? DEFAULT_USER_WRITE_PER_MIN;
  const userWritePerHour =
    options.userWritePerHour ?? DEFAULT_USER_WRITE_PER_HOUR;
  const globalMaxConcurrency = Math.max(
    1,
    options.globalMaxConcurrency ?? DEFAULT_GLOBAL_MAX_CONCURRENCY,
  );
  const globalTokensPerMin = Math.max(
    1,
    options.globalTokensPerMin ?? DEFAULT_GLOBAL_TOKENS_PER_MIN,
  );
  const circuitFailureThreshold = Math.max(
    1,
    options.circuitFailureThreshold ?? DEFAULT_CIRCUIT_FAILURE_THRESHOLD,
  );
  const circuitCooldownMs =
    options.circuitCooldownMs ?? DEFAULT_CIRCUIT_COOLDOWN_MS;

  const loginWindows = new Map<string, number[]>();
  const userWriteWindows = new Map<string, number[]>();

  let tokens = globalTokensPerMin;
  let lastRefillMs = now();

  let activeSlots = 0;
  const slotWaiters: (() => void)[] = [];

  let circuitState: "closed" | "open" | "half_open" = "closed";
  let consecutiveFailures = 0;
  let openedUntilMs = 0;
  let halfOpenProbeInFlight = false;

  function checkLoginAttempt(clientIp: string): LimitDecision {
    const currentMs = now();
    const cutoff = currentMs - loginWindowMs;
    pruneMapIfOversized(loginWindows, cutoff);
    const recent = pruneWindow(loginWindows.get(clientIp) ?? [], cutoff);
    if (recent.length >= loginMaxAttempts) {
      loginWindows.set(clientIp, recent);
      const oldest = recent[0] ?? currentMs;
      return {
        allowed: false,
        retryAfterSeconds: secondsUntilAvailable(
          oldest,
          loginWindowMs,
          currentMs,
        ),
      };
    }
    recent.push(currentMs);
    loginWindows.set(clientIp, recent);
    return { allowed: true };
  }

  function checkUserWrite(accountKey: string): LimitDecision {
    const currentMs = now();
    const hourCutoff = currentMs - HOUR_MS;
    pruneMapIfOversized(userWriteWindows, hourCutoff);
    const hourEvents = pruneWindow(
      userWriteWindows.get(accountKey) ?? [],
      hourCutoff,
    );
    if (hourEvents.length >= userWritePerHour) {
      userWriteWindows.set(accountKey, hourEvents);
      const oldest = hourEvents[0] ?? currentMs;
      return {
        allowed: false,
        retryAfterSeconds: secondsUntilAvailable(oldest, HOUR_MS, currentMs),
      };
    }

    const minCutoff = currentMs - MINUTE_MS;
    const minEvents = pruneWindow(hourEvents, minCutoff);
    if (minEvents.length >= userWritePerMin) {
      userWriteWindows.set(accountKey, hourEvents);
      const oldest = minEvents[0] ?? currentMs;
      return {
        allowed: false,
        retryAfterSeconds: secondsUntilAvailable(oldest, MINUTE_MS, currentMs),
      };
    }

    hourEvents.push(currentMs);
    userWriteWindows.set(accountKey, hourEvents);
    return { allowed: true };
  }

  function consumeGlobalToken(): LimitDecision {
    const currentMs = now();
    const elapsedMs = Math.max(0, currentMs - lastRefillMs);
    if (elapsedMs > 0) {
      const refillRatePerMs = globalTokensPerMin / MINUTE_MS;
      tokens = Math.min(
        globalTokensPerMin,
        tokens + elapsedMs * refillRatePerMs,
      );
      lastRefillMs = currentMs;
    }
    if (tokens < 1) {
      const msPerToken = MINUTE_MS / globalTokensPerMin;
      const missing = 1 - tokens;
      return {
        allowed: false,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((missing * msPerToken) / 1000),
        ),
      };
    }
    tokens -= 1;
    return { allowed: true };
  }

  async function acquireSlot(): Promise<void> {
    if (activeSlots < globalMaxConcurrency) {
      activeSlots += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      slotWaiters.push(resolve);
    });
    activeSlots += 1;
  }

  function releaseSlot(): void {
    activeSlots = Math.max(0, activeSlots - 1);
    const next = slotWaiters.shift();
    if (next !== undefined) {
      next();
    }
  }

  async function withGlobalSlot<T>(work: () => Promise<T>): Promise<T> {
    await acquireSlot();
    try {
      return await work();
    } finally {
      releaseSlot();
    }
  }

  function checkCircuit(): LimitDecision {
    const currentMs = now();
    if (circuitState === "closed") {
      return { allowed: true };
    }
    if (circuitState === "open") {
      if (currentMs < openedUntilMs) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(
            1,
            Math.ceil((openedUntilMs - currentMs) / 1000),
          ),
        };
      }
      circuitState = "half_open";
      halfOpenProbeInFlight = true;
      return { allowed: true };
    }
    if (halfOpenProbeInFlight) {
      return { allowed: false, retryAfterSeconds: 1 };
    }
    halfOpenProbeInFlight = true;
    return { allowed: true };
  }

  function recordSuccess(): void {
    consecutiveFailures = 0;
    circuitState = "closed";
    openedUntilMs = 0;
    halfOpenProbeInFlight = false;
  }

  function recordUpstreamFailure(): void {
    if (circuitState === "half_open") {
      circuitState = "open";
      openedUntilMs = now() + circuitCooldownMs;
      halfOpenProbeInFlight = false;
      return;
    }
    consecutiveFailures += 1;
    if (consecutiveFailures >= circuitFailureThreshold) {
      circuitState = "open";
      openedUntilMs = now() + circuitCooldownMs;
      halfOpenProbeInFlight = false;
    }
  }

  function releaseHalfOpenProbe(): void {
    if (circuitState === "half_open") {
      halfOpenProbeInFlight = false;
    }
  }

  function isCircuitOpen(): boolean {
    return circuitState === "open" && now() < openedUntilMs;
  }

  return {
    checkLoginAttempt,
    checkUserWrite,
    checkCircuit,
    consumeGlobalToken,
    withGlobalSlot,
    recordSuccess,
    recordUpstreamFailure,
    releaseHalfOpenProbe,
    isCircuitOpen,
  };
}
