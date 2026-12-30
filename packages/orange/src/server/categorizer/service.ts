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
import {
  createThrottleBackoff,
  isThrottledError,
  runProbeThenDrain,
  type ThrottleBackoff,
} from "./backoff.ts";
import { enrichStory, needsEnrichment } from "./enrich.ts";
import type { PredicateEvaluator } from "./evaluator.ts";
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
  skippedByBackoff: false,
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

type CycleContext = {
  readonly deps: CategorizerDeps;
  readonly now: () => Date;
  readonly scorer: ReturnType<typeof createStoryScorer>;
  readonly spendStatus: () => Promise<SpendStatusDto>;
  readonly backoff: ThrottleBackoff;
  readonly isStopping: () => boolean;
};

async function executeCycle(
  ctx: CycleContext,
): Promise<CategorizationCycleSummary> {
  const { deps, now, scorer, spendStatus, backoff } = ctx;
  const { store, metrics, evaluate } = deps;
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
  if (backoff.isBackedOff(startedMs)) {
    return { ...EMPTY_SUMMARY, skippedByBackoff: true };
  }

  const inProbe = backoff.isProbing();
  await store.ensurePresetCategoryRules();
  const rules = await store.listAllActiveCategoryRules();
  const presets = dedupePredicates(rules.filter((rule) => rule.isPreset));
  const withCustom = customEnabled ? dedupePredicates(rules) : presets;
  const presetHashes = new Set(presets.map((predicate) => predicate.hash));

  const stories = await listCandidateStories(deps.upstream);
  const itemIds = stories.map((story) => story.id);
  const [enrichments, missingFor] = await Promise.all([
    store.getStoryEnrichmentsByIds(itemIds),
    scorer.missingPredicates(itemIds, withCustom),
  ]);

  const cycle = {
    enriched: 0,
    evaluated: 0,
    written: 0,
    costUsd: 0,
    throttled: false,
  };
  const failures: unknown[] = [];

  const shouldStop = (): boolean =>
    ctx.isStopping() ||
    cycle.throttled ||
    budget.allPaused ||
    now().getTime() - startedMs > CYCLE_START_BUDGET_MS;

  const processStory = async (story: UpstreamStory): Promise<void> => {
    try {
      const existing = enrichments.get(story.id);
      let enrichment = existing;
      if (enrichment === undefined || needsEnrichment(story, existing)) {
        enrichment = await enrichStory(deps, story, articleFetch);
        cycle.enriched += 1;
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
      const result = await scorer.scoreStory(evaluate, enrichment, predicates);
      cycle.evaluated += 1;
      cycle.written += result.written;
      cycle.costUsd += result.costUsd;
      budget = await spendStatus();
    } catch (error) {
      if (isThrottledError(error)) {
        const firstInCycle = !cycle.throttled;
        cycle.throttled = true;
        if (firstInCycle && !inProbe) {
          deps.reportError(error);
        }
        return;
      }
      failures.push(error);
      deps.reportError(error);
    }
  };

  await (inProbe
    ? runProbeThenDrain({
        stories,
        shouldStop,
        processStory,
        drainRemaining: (rest) => forEachUntil(rest, shouldStop, processStory),
        hasEvaluated: () => cycle.evaluated > 0,
        isThrottled: () => cycle.throttled,
        onRecovered: backoff.reset,
      })
    : forEachUntil(stories, shouldStop, processStory));

  if (cycle.throttled) {
    backoff.engage(now().getTime());
  } else if (failures.length > 0 && cycle.evaluated + cycle.enriched === 0) {
    // One bad page is noise. Every story failing with non-throttled errors is
    // an outage Temporal should record against the run.
    throw failures[0];
  }
  return {
    skippedByFlag: false,
    skippedByBudget: budget.allPaused,
    skippedByBackoff: cycle.throttled,
    customPausedByBudget: budget.customPaused,
    scannedStories: stories.length,
    enrichedStories: cycle.enriched,
    evaluatedStories: cycle.evaluated,
    scoresWritten: cycle.written,
    estimatedUsd: cycle.costUsd,
  };
}

async function runRuleBackfill(
  ctx: CycleContext,
  evaluator: PredicateEvaluator,
  rule: CategoryRuleRecord,
): Promise<void> {
  const predicates = dedupePredicates([rule]);
  const itemIds = await ctx.deps.store.getRecentEnrichedItemIds(
    new Date(ctx.now().getTime() - BACKFILL_WINDOW_MS),
    BACKFILL_STORY_LIMIT,
  );
  const [enrichments, missingFor] = await Promise.all([
    ctx.deps.store.getStoryEnrichmentsByIds(itemIds),
    ctx.scorer.missingPredicates(itemIds, predicates),
  ]);
  const state = { stopped: false, throttled: false };
  await forEachUntil(
    [...enrichments.values()],
    () =>
      ctx.isStopping() ||
      state.stopped ||
      state.throttled ||
      ctx.backoff.isBackedOff(ctx.now().getTime()),
    async (enrichment) => {
      try {
        await ctx.scorer.scoreStory(
          evaluator,
          enrichment,
          missingFor(enrichment.hnItemId),
        );
        const budget = await ctx.spendStatus();
        state.stopped ||= budget.customPaused;
      } catch (error) {
        if (isThrottledError(error)) {
          const firstInBackfill = !state.throttled;
          state.throttled = true;
          const nowMs = ctx.now().getTime();
          if (
            firstInBackfill &&
            !ctx.backoff.isBackedOff(nowMs) &&
            ctx.backoff.engage(nowMs)
          ) {
            ctx.deps.reportError(error);
          }
          return;
        }
        ctx.deps.reportError(error);
      }
    },
  );
}

export function createCategorizer(deps: CategorizerDeps): Categorizer {
  const { store, metrics, evaluate } = deps;
  const now = deps.now ?? (() => new Date());
  const guard = createSpendGuard(store, now);
  const backoff = createThrottleBackoff(metrics);
  const backfillStarts = new Map<string, number[]>();
  const activeBackfills = new Map<symbol, Promise<void>>();
  let activeCycle: Promise<CategorizationCycleSummary> | null = null;
  let stopping = false;

  const spendStatus = async (): Promise<SpendStatusDto> => {
    const status = await guard.status();
    metrics.categorizationSpendUsd.set(status.estimatedUsd);
    return status;
  };

  const ctx: CycleContext = {
    deps,
    now,
    scorer: createStoryScorer({ store, metrics, guard, now }),
    spendStatus,
    backoff,
    isStopping: () => stopping,
  };

  async function runTrackedCycle(): Promise<CategorizationCycleSummary> {
    try {
      return await executeCycle(ctx);
    } finally {
      activeCycle = null;
    }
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
      const nowMs = now().getTime();
      const [enabled, customEnabled, budget] = await Promise.all([
        deps.behavior.categorizationEnabled(),
        deps.behavior.customCategoriesEnabled(),
        spendStatus(),
      ]);
      if (
        evaluate === null ||
        !enabled ||
        !customEnabled ||
        budget.customPaused ||
        backoff.isBackedOff(nowMs) ||
        backoff.isProbing()
      ) {
        return "paused";
      }
      const recent = (backfillStarts.get(accountId) ?? []).filter(
        (startedMs) => nowMs - startedMs < HOUR_MS,
      );
      if (recent.length >= MAX_BACKFILLS_PER_HOUR) return "rate_limited";
      backfillStarts.set(accountId, [...recent, nowMs]);

      const key = Symbol(rule.id);
      const run = async () => {
        try {
          await runRuleBackfill(ctx, evaluate, rule);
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
