import type { HnMetrics } from "@shepherdjerred/orange/server/metrics.ts";
import type {
  CategoryRuleRecord,
  StoryEnrichmentRecord,
} from "@shepherdjerred/orange/server/store-category-types.ts";
import type { HnStore } from "@shepherdjerred/orange/server/store-types.ts";
import {
  EvaluationError,
  MAX_PREDICATES_PER_CALL,
  type CategoryPredicate,
  type PredicateEvaluator,
} from "./evaluator.ts";
import type { createSpendGuard } from "./spend-guard.ts";

/** One entry per distinct category text, however many accounts share it. */
export function dedupePredicates(
  rules: readonly CategoryRuleRecord[],
): CategoryPredicate[] {
  const byHash = new Map<string, CategoryPredicate>();
  for (const rule of rules) {
    if (!byHash.has(rule.normalizedHash)) {
      byHash.set(rule.normalizedHash, {
        hash: rule.normalizedHash,
        promptText: rule.promptText,
      });
    }
  }
  return [...byHash.values()].slice(0, MAX_PREDICATES_PER_CALL);
}

export function createStoryScorer(deps: {
  readonly store: HnStore;
  readonly metrics: HnMetrics;
  readonly guard: ReturnType<typeof createSpendGuard>;
  readonly now: () => Date;
}) {
  const { store, metrics, guard, now } = deps;

  /** Scores the predicates this story lacks. Returns what was written. */
  async function scoreStory(
    evaluator: PredicateEvaluator,
    enrichment: StoryEnrichmentRecord,
    predicates: readonly CategoryPredicate[],
  ): Promise<{ readonly written: number; readonly costUsd: number }> {
    if (predicates.length === 0) return { written: 0, costUsd: 0 };
    try {
      const result = await evaluator({
        content: enrichment.excerpt,
        predicates,
      });
      await guard.record(result.usage, predicates.length);
      const written = await store.upsertStoryCategoryScores(
        [...result.probabilities].map(([predicateHash, probability]) => ({
          hnItemId: enrichment.hnItemId,
          predicateHash,
          probability,
          model: result.model,
          evaluatedAt: now(),
        })),
      );
      await store.markStoryCategorized(enrichment.hnItemId, now());
      metrics.categorizationEvaluationsTotal.inc({ outcome: "ok" });
      return { written, costUsd: result.usage.costUsd };
    } catch (error) {
      if (error instanceof EvaluationError && error.usage !== null) {
        await guard.record(error.usage, predicates.length);
      }
      metrics.categorizationEvaluationsTotal.inc({
        outcome:
          error instanceof EvaluationError && error.throttled
            ? "throttled"
            : "error",
      });
      throw error;
    }
  }

  async function missingPredicates(
    itemIds: readonly number[],
    predicates: readonly CategoryPredicate[],
  ): Promise<(itemId: number) => readonly CategoryPredicate[]> {
    const scores = await store.getStoryCategoryScoresByIds(
      itemIds,
      predicates.map((predicate) => predicate.hash),
    );
    return (itemId) => {
      const known = new Set(
        (scores.get(itemId) ?? []).map((score) => score.predicateHash),
      );
      return predicates.filter((predicate) => !known.has(predicate.hash));
    };
  }

  return { scoreStory, missingPredicates };
}
