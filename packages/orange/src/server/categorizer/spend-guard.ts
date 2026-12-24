import type { SpendStatusDto } from "@shepherdjerred/orange/shared/categories.ts";
import type { HnStore } from "@shepherdjerred/orange/server/store-types.ts";
import { CATEGORIZER_WORKLOAD, type EvaluationUsage } from "./evaluator.ts";
import { currentUtcMonthKey, evaluateBudgetState } from "./predicate-hash.ts";

export type SpendGuard = {
  readonly status: () => Promise<SpendStatusDto>;
  readonly record: (
    usage: EvaluationUsage,
    predicateCount: number,
  ) => Promise<void>;
};

/**
 * The app-side half of the monthly cap. `llm-gateway` enforces the hard limit;
 * this stops earlier so shared presets outlive custom categories.
 */
export function createSpendGuard(
  store: Pick<HnStore, "getMonthlyLlmSpendUsd" | "recordLlmSpend">,
  now: () => Date,
): SpendGuard {
  return {
    async status() {
      const monthKey = currentUtcMonthKey(now());
      return evaluateBudgetState(
        monthKey,
        await store.getMonthlyLlmSpendUsd(monthKey),
      );
    },
    record: (usage, predicateCount) =>
      store.recordLlmSpend({
        monthKey: currentUtcMonthKey(now()),
        workload: CATEGORIZER_WORKLOAD,
        storyCount: 1,
        predicateCount,
        inputTokens: usage.inputTokens,
        cachedInputTokens: usage.cachedInputTokens,
        cacheWriteTokens: usage.cacheWriteTokens,
        estimatedUsd: usage.costUsd,
      }),
  };
}
