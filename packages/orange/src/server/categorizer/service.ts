import type { HnBehaviorConfig } from "@shepherdjerred/orange/config.ts";
import {
  MAX_BACKFILLS_PER_HOUR,
  type CategorizationCycleSummary,
  type SpendStatusDto,
} from "@shepherdjerred/orange/shared/categories.ts";
import type { ContentResolver } from "@shepherdjerred/orange/server/content-resolver/types.ts";
import type {
  HnUpstream,
  UpstreamStory,
} from "@shepherdjerred/orange/server/hn-upstream/types.ts";
import type { HnMetrics } from "@shepherdjerred/orange/server/metrics.ts";
import type { CategoryRuleRecord } from "@shepherdjerred/orange/server/store-category-types.ts";
import type { HnStore } from "@shepherdjerred/orange/server/store-types.ts";
import { enrichStory, needsEnrichment } from "./enrich.ts";
import { EvaluationError, type PredicateEvaluator } from "./evaluator.ts";
import { createStoryScorer, dedupePredicates } from "./scoring.ts";
import { createSpendGuard } from "./spend-guard.ts";

const TOP_STORY_LIMIT = 100;
const SECONDARY_FEEDS = ["best", "ask", "show"] as const;
const SECONDARY_FEED_SIZE = 30;
const CONCURRENCY = 4;
/** Temporal gives the call 120 s; stop starting stories well before that. */
const CYCLE_START_BUDGET_MS = 70_000;
const BACKFILL_WINDOW_MS = 48 * 60 * 60_000;
const BACKFILL_STORY_LIMIT = 250;
const HOUR_MS = 60 * 60_000;

export type BackfillOutcome = "started" | "rate_limited" | "paused";

export type Categorizer = {
  readonly runCycle: () => Promise<CategorizationCycleSummary>;
  readonly backfillRule: (
    accountId: string,
    rule: CategoryRuleRecord,
  ) => Promise<BackfillOutcome>;
  readonly spendStatus: () => Promise<SpendStatusDto>;
  /** Resolves once every backfill started so far has finished. */
  readonly idle: () => Promise<void>;
  /** Finishes the stories in hand and starts no more. */
  readonly stop: () => Promise<void>;
};

export type CategorizerDeps = {
  readonly store: HnStore;
  readonly upstream: HnUpstream;
  readonly behavior: HnBehaviorConfig;
  readonly resolver: ContentResolver;
  /** Null when no gateway is configured, which reports as switched off. */
  readonly evaluate: PredicateEvaluator | null;
  readonly metrics: HnMetrics;
  readonly reportError: (error: unknown) => void;
  readonly now?: (() => Date) | undefined;
};

const EMPTY_SUMMARY: CategorizationCycleSummary = {
  skippedByFlag: false,
  skippedByBudget: false,
  customPausedByBudget: false,
  scannedStories: 0,
  enrichedStories: 0,
  evaluatedStories: 0,
  scoresWritten: 0,
  estimatedUsd: 0,
};

/** Runs `work` over `items` with bounded concurrency until `stop` is true. */
async function forEachUntil<T>(
  items: readonly T[],
  stop: () => boolean,
  work: (item: T) => Promise<void>,
): Promise<void> {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (;;) {
        if (stop()) return;
        const item = queue.shift();
        if (item === undefined) return;
        await work(item);
      }
    }),
  );
}

async function listCandidateStories(
  upstream: HnUpstream,
): Promise<readonly UpstreamStory[]> {
  const [topIds, ...pages] = await Promise.all([
    upstream.getTopStoryIds(TOP_STORY_LIMIT),
    ...SECONDARY_FEEDS.map((kind) =>
      upstream.getFeedPage(kind, 0, SECONDARY_FEED_SIZE),
    ),
  ]);
  const byId = new Map<number, UpstreamStory>();
  for (const story of await upstream.getStoriesByIds(topIds)) {
    byId.set(story.id, story);
  }
  for (const story of pages.flatMap((page) => page.items)) {
    byId.set(story.id, story);
  }
  return [...byId.values()].filter(
    (story) => story.itemType === "story" && !story.dead,
  );
}

export function createCategorizer(deps: CategorizerDeps): Categorizer {
  const { store, metrics, evaluate } = deps;
  const now = deps.now ?? (() => new Date());
  const guard = createSpendGuard(store, now);
  const backfillStarts = new Map<string, number[]>();
  const activeBackfills = new Map<symbol, Promise<void>>();
  let activeCycle: Promise<CategorizationCycleSummary> | null = null;
  let stopping = false;

  const spendStatus = async (): Promise<SpendStatusDto> => {
    const status = await guard.status();
    metrics.categorizationSpendUsd.set(status.estimatedUsd);
    return status;
  };

  const { scoreStory, missingPredicates } = createStoryScorer({
    store,
    metrics,
    guard,
    now,
  });

  async function runCycleOnce(): Promise<CategorizationCycleSummary> {
    const startedMs = now().getTime();
    const [enabled, customEnabled, articleFetch] = await Promise.all([
      deps.behavior.categorizationEnabled(),
      deps.behavior.customCategoriesEnabled(),
      deps.behavior.articleEnrichmentEnabled(),
    ]);
    if (!enabled || evaluate === null) {
      return { ...EMPTY_SUMMARY, skippedByFlag: true };
    }
    let budget = await spendStatus();
    if (budget.allPaused) {
      return {
        ...EMPTY_SUMMARY,
        skippedByBudget: true,
        customPausedByBudget: true,
      };
    }

    await store.ensurePresetCategoryRules();
    const rules = await store.listAllActiveCategoryRules();
    const presets = dedupePredicates(rules.filter((rule) => rule.isPreset));
    const withCustom = customEnabled ? dedupePredicates(rules) : presets;
    const presetHashes = new Set(presets.map((predicate) => predicate.hash));

    const stories = await listCandidateStories(deps.upstream);
    const itemIds = stories.map((story) => story.id);
    const [enrichments, missingFor] = await Promise.all([
      store.getStoryEnrichmentsByIds(itemIds),
      missingPredicates(itemIds, withCustom),
    ]);

    const totals = { enriched: 0, evaluated: 0, written: 0, costUsd: 0 };
    const failures: unknown[] = [];
    let throttled = false;

    await forEachUntil(
      stories,
      () =>
        stopping ||
        throttled ||
        budget.allPaused ||
        now().getTime() - startedMs > CYCLE_START_BUDGET_MS,
      async (story) => {
        try {
          const existing = enrichments.get(story.id);
          let enrichment = existing;
          if (enrichment === undefined || needsEnrichment(story, existing)) {
            enrichment = await enrichStory(deps, story, articleFetch);
            totals.enriched += 1;
            metrics.contentResolutionTotal.inc({
              source: enrichment.contentSource,
            });
          }
          // A thread that turns up the first readable copy deserves a fresh
          // look; otherwise only ask what has never been asked.
          const unlocked =
            existing?.contentSource === "hn_only" &&
            enrichment.contentSource !== "hn_only";
          const wanted = unlocked ? withCustom : missingFor(story.id);
          const predicates = budget.customPaused
            ? wanted.filter((predicate) => presetHashes.has(predicate.hash))
            : wanted;
          if (predicates.length === 0) return;
          const result = await scoreStory(evaluate, enrichment, predicates);
          totals.evaluated += 1;
          totals.written += result.written;
          totals.costUsd += result.costUsd;
          budget = await spendStatus();
        } catch (error) {
          throttled ||= error instanceof EvaluationError && error.throttled;
          failures.push(error);
          deps.reportError(error);
        }
      },
    );

    // One bad page is noise. Every story failing is an outage Temporal should
    // record against the run.
    if (failures.length > 0 && totals.evaluated + totals.enriched === 0) {
      throw failures[0];
    }
    return {
      skippedByFlag: false,
      skippedByBudget: budget.allPaused,
      customPausedByBudget: budget.customPaused,
      scannedStories: stories.length,
      enrichedStories: totals.enriched,
      evaluatedStories: totals.evaluated,
      scoresWritten: totals.written,
      estimatedUsd: totals.costUsd,
    };
  }

  async function runTrackedCycle(): Promise<CategorizationCycleSummary> {
    try {
      return await runCycleOnce();
    } finally {
      activeCycle = null;
    }
  }

  async function runBackfill(
    evaluator: PredicateEvaluator,
    rule: CategoryRuleRecord,
  ): Promise<void> {
    const predicates = dedupePredicates([rule]);
    const itemIds = await store.getRecentEnrichedItemIds(
      new Date(now().getTime() - BACKFILL_WINDOW_MS),
      BACKFILL_STORY_LIMIT,
    );
    const [enrichments, missingFor] = await Promise.all([
      store.getStoryEnrichmentsByIds(itemIds),
      missingPredicates(itemIds, predicates),
    ]);
    let stopped = false;
    await forEachUntil(
      [...enrichments.values()],
      () => stopping || stopped,
      async (enrichment) => {
        try {
          await scoreStory(
            evaluator,
            enrichment,
            missingFor(enrichment.hnItemId),
          );
          const budget = await spendStatus();
          stopped ||= budget.customPaused;
        } catch (error) {
          stopped ||= error instanceof EvaluationError && error.throttled;
          deps.reportError(error);
        }
      },
    );
  }

  const idle = async (): Promise<void> => {
    await Promise.all(activeBackfills.values());
  };

  return {
    spendStatus,
    runCycle() {
      // A Temporal retry can arrive while a slow cycle is still working; join
      // it rather than paying for the same stories twice.
      activeCycle ??= runTrackedCycle();
      return activeCycle;
    },
    async backfillRule(accountId, rule) {
      const [enabled, customEnabled, budget] = await Promise.all([
        deps.behavior.categorizationEnabled(),
        deps.behavior.customCategoriesEnabled(),
        spendStatus(),
      ]);
      if (
        evaluate === null ||
        !enabled ||
        !customEnabled ||
        budget.customPaused
      ) {
        return "paused";
      }
      const nowMs = now().getTime();
      const recent = (backfillStarts.get(accountId) ?? []).filter(
        (startedMs) => nowMs - startedMs < HOUR_MS,
      );
      if (recent.length >= MAX_BACKFILLS_PER_HOUR) return "rate_limited";
      backfillStarts.set(accountId, [...recent, nowMs]);

      const key = Symbol(rule.id);
      const run = async () => {
        try {
          await runBackfill(evaluate, rule);
        } catch (error) {
          deps.reportError(error);
        } finally {
          activeBackfills.delete(key);
        }
      };
      activeBackfills.set(key, run());
      return "started";
    },
    idle,
    async stop() {
      stopping = true;
      await idle();
      if (activeCycle !== null) await activeCycle;
    },
  };
}
