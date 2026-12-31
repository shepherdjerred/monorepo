/** Call, cost, time and concurrency limits for one categorization run. */

import { LlmCategorizerError } from "./errors.ts";

export type LlmCategorizerLimits = {
  /** Transactions sent to the model at the same time. */
  readonly maxConcurrency: number;
  /** Model calls one run may start, across all passes. */
  readonly maxCallsPerRun: number;
  /** Calls stop once the run has spent this much. */
  readonly maxCostUsdPerRun: number;
  /** Results at or above this size always get a second pass. */
  readonly largeAmountCents: number;
  readonly callTimeoutMs: number;
  /** No transaction is sent to the model later than this into a batch. */
  readonly startWindowMs: number;
  /** Calls still running this far into a batch are given up. */
  readonly batchTimeoutMs: number;
};

/** What a run has used. A run can take several batches, each its own request. */
export type ModelSpend = { readonly calls: number; readonly costUsd: number };

const NOTHING_SPENT: ModelSpend = { calls: 0, costUsd: 0 };

/**
 * Counts what a run spends. The checks happen before a call starts, so calls
 * already in flight, and a structured call's schema retries, can pass a limit.
 */
export class RunSpend {
  private callCount = 0;
  private spentUsd = 0;

  /** `earlier` is what the run's previous batches used. */
  constructor(
    private readonly limits: LlmCategorizerLimits,
    private readonly earlier: ModelSpend = NOTHING_SPENT,
  ) {}

  /** In this batch only, like `costUsd`. */
  get calls(): number {
    return this.callCount;
  }

  get costUsd(): number {
    return this.spentUsd;
  }

  startCall(): void {
    if (this.earlier.calls + this.callCount >= this.limits.maxCallsPerRun) {
      throw new LlmCategorizerError(
        "run_limit",
        `This run reached its limit of ${String(this.limits.maxCallsPerRun)} model calls`,
      );
    }
    if (this.earlier.costUsd + this.spentUsd >= this.limits.maxCostUsdPerRun) {
      throw new LlmCategorizerError(
        "run_limit",
        `This run reached its limit of $${this.limits.maxCostUsdPerRun.toFixed(2)}`,
      );
    }
    this.callCount += 1;
  }

  /** `extraCalls` are schema retries made after the call `startCall` counted. */
  record(usage: { readonly costUsd: number; readonly extraCalls?: number }) {
    this.spentUsd += usage.costUsd;
    this.callCount += usage.extraCalls ?? 0;
  }
}

/** Runs at most `max` tasks at once and starts the rest in order. */
export function createLimiter(max: number) {
  let active = 0;
  const waiting: (() => void)[] = [];

  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= max) {
      // The finishing task hands its slot over, so `active` stays the same.
      await new Promise<void>((resolve) => {
        waiting.push(resolve);
      });
    } else {
      active += 1;
    }
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next === undefined) active -= 1;
      else next();
    }
  };
}
