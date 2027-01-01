import {
  TextModerationError,
  type AggregateLlmUsage,
} from "@shepherdjerred/llm-runtime";

export const FREE_MODERATION_USAGE: AggregateLlmUsage = {
  tokens: {
    input: 0,
    output: 0,
    cachedInput: 0,
    cacheWrite: 0,
    reasoning: 0,
    total: 0,
  },
  catalogCostUsd: 0,
};

const MODERATION_RETRY_DELAYS_MS = [250, 750] as const;

export type ModerationSleep = (ms: number) => Promise<void>;

export type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };

export async function settlePromise<T>(
  promise: Promise<T>,
): Promise<Settled<T>> {
  try {
    return { ok: true, value: await promise };
  } catch (error: unknown) {
    return { ok: false, error };
  }
}

function isRetryableRateLimit(error: unknown): boolean {
  return (
    error instanceof TextModerationError &&
    error.status === 429 &&
    !error.budgetExceeded
  );
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Retries transient provider HTTP 429 rate-limit responses with bounded
 * backoff while failing fast on gateway budget exhaustion and other errors.
 */
export async function withModerationRateLimitBackoff<T>(
  operation: () => Promise<T>,
  sleep: ModerationSleep = defaultSleep,
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error: unknown) {
      const delayMs = MODERATION_RETRY_DELAYS_MS[attempt];
      if (delayMs === undefined || !isRetryableRateLimit(error)) {
        throw error;
      }
      await sleep(delayMs);
    }
  }
}
