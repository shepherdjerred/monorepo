import { describe, expect, test, vi } from "vitest";
import type { HnBehaviorConfig } from "@shepherdjerred/orange/config.ts";
import { createFixtureContentResolver } from "@shepherdjerred/orange/server/content-resolver/index.ts";
import { createFixtureHnUpstream } from "@shepherdjerred/orange/server/hn-upstream/fixture.ts";
import { createHnMetrics } from "@shepherdjerred/orange/server/metrics.ts";
import { MemoryHnStore } from "@shepherdjerred/orange/server/store-memory.ts";
import { PRESET_CATEGORIES } from "@shepherdjerred/orange/shared/preset-categories.ts";
import {
  EvaluationError,
  fixtureEvaluator,
  type PredicateEvaluator,
} from "./evaluator.ts";
import { currentUtcMonthKey } from "./predicate-hash.ts";
import { createCategorizer } from "./service.ts";
import { loadStoryTopics } from "./story-topics.ts";

function behavior(
  overrides: Partial<Record<"categorization" | "custom", boolean>> = {},
): HnBehaviorConfig {
  return {
    loginEnabled: () => Promise.resolve(true),
    writesEnabled: () => Promise.resolve(true),
    rankSnapshotEnabled: () => Promise.resolve(true),
    loginAllowlist: () => Promise.resolve([]),
    categorizationEnabled: () =>
      Promise.resolve(overrides.categorization ?? true),
    customCategoriesEnabled: () => Promise.resolve(overrides.custom ?? true),
    articleEnrichmentEnabled: () => Promise.resolve(true),
  };
}

function setup(options?: {
  readonly evaluate?: PredicateEvaluator;
  readonly behavior?: HnBehaviorConfig;
}) {
  const store = new MemoryHnStore();
  const evaluate = vi.fn(options?.evaluate ?? fixtureEvaluator);
  const reportError = vi.fn();
  const categorizer = createCategorizer({
    store,
    upstream: createFixtureHnUpstream(),
    behavior: options?.behavior ?? behavior(),
    resolver: createFixtureContentResolver(),
    evaluate,
    metrics: createHnMetrics(),
    reportError,
  });
  return { store, evaluate, reportError, categorizer };
}

async function spend(store: MemoryHnStore, estimatedUsd: number) {
  await store.recordLlmSpend({
    monthKey: currentUtcMonthKey(),
    workload: "orange-categorizer",
    storyCount: 1,
    predicateCount: 1,
    inputTokens: 1,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    estimatedUsd,
  });
}

const account = (store: MemoryHnStore, hnUsername = "alice") =>
  store.upsertAccountLogin({
    hnUsername,
    encryptedHnCookie: "x",
    hnKarma: null,
  });

describe("categorization cycle", () => {
  test("scores every story once and asks nothing on the next cycle", async () => {
    const { categorizer, evaluate } = setup();
    const first = await categorizer.runCycle();
    expect(first.evaluatedStories).toBe(first.scannedStories);
    expect(first.scoresWritten).toBe(
      first.scannedStories * PRESET_CATEGORIES.length,
    );
    const calls = evaluate.mock.calls.length;

    const second = await categorizer.runCycle();
    expect(second.evaluatedStories).toBe(0);
    expect(evaluate.mock.calls.length).toBe(calls);
  });

  test("shares one evaluation between accounts with equivalent prompts", async () => {
    const { categorizer, evaluate, store } = setup();
    const [alice, bob] = [await account(store), await account(store, "bob")];
    await store.createCustomCategoryRule(alice.id, {
      name: "DB",
      promptText: "Posts about  databases",
    });
    await store.createCustomCategoryRule(bob.id, {
      name: "Databases",
      promptText: "posts about databases",
    });
    await categorizer.runCycle();
    expect(evaluate.mock.calls[0]?.[0].predicates).toHaveLength(
      PRESET_CATEGORIES.length + 1,
    );
  });

  test("joins a cycle that is already running", async () => {
    const { categorizer, evaluate } = setup();
    const [a, b] = await Promise.all([
      categorizer.runCycle(),
      categorizer.runCycle(),
    ]);
    expect(b).toEqual(a);
    expect(evaluate.mock.calls.length).toBe(a.evaluatedStories);
  });

  test("does nothing while the flag is off", async () => {
    const { categorizer, evaluate } = setup({
      behavior: behavior({ categorization: false }),
    });
    const summary = await categorizer.runCycle();
    expect(summary.skippedByFlag).toBe(true);
    expect(evaluate).not.toHaveBeenCalled();
  });

  test("keeps presets and drops custom categories at the $18 pause", async () => {
    const { categorizer, evaluate, store } = setup();
    const alice = await account(store);
    const rule = await store.createCustomCategoryRule(alice.id, {
      name: "DB",
      promptText: "databases",
    });
    await spend(store, 18);
    const summary = await categorizer.runCycle();
    expect(summary.customPausedByBudget).toBe(true);
    expect(evaluate.mock.calls[0]?.[0].predicates).toHaveLength(
      PRESET_CATEGORIES.length,
    );
    expect(await categorizer.backfillRule(alice.id, rule)).toBe("paused");
  });

  test("makes no calls at the $19.50 pause", async () => {
    const { categorizer, evaluate, store } = setup();
    await spend(store, 19.5);
    const summary = await categorizer.runCycle();
    expect(summary.skippedByBudget).toBe(true);
    expect(evaluate).not.toHaveBeenCalled();
  });

  test("stops mid-cycle once its own spend reaches the cap", async () => {
    const { categorizer, evaluate, store } = setup({
      evaluate: async (input) => ({
        ...(await fixtureEvaluator(input)),
        usage: {
          inputTokens: 1,
          cachedInputTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 10,
        },
      }),
    });
    const summary = await categorizer.runCycle();
    expect(summary.skippedByBudget).toBe(true);
    expect(evaluate.mock.calls.length).toBeLessThan(summary.scannedStories);
    expect(await store.getMonthlyLlmSpendUsd(currentUtcMonthKey())).toBe(
      evaluate.mock.calls.length * 10,
    );
  });

  test("stops after a throttled call and still records its cost", async () => {
    const { categorizer, evaluate, reportError, store } = setup({
      evaluate: () =>
        Promise.reject(
          new EvaluationError("429", {
            throttled: true,
            usage: {
              inputTokens: 1,
              cachedInputTokens: 0,
              cacheWriteTokens: 0,
              costUsd: 0.5,
            },
            cause: null,
          }),
        ),
    });
    await categorizer.runCycle();
    expect(evaluate.mock.calls.length).toBeLessThanOrEqual(4);
    expect(reportError).toHaveBeenCalled();
    expect(await store.getMonthlyLlmSpendUsd(currentUtcMonthKey())).toBe(
      evaluate.mock.calls.length * 0.5,
    );
  });
});

describe("custom category backfill", () => {
  test("scores recent stories at once, up to three times an hour", async () => {
    const { categorizer, store } = setup();
    await categorizer.runCycle();
    const alice = await account(store);
    const outcomes: string[] = [];
    for (const word of ["postgres", "kernel", "browser", "satellite"]) {
      const rule = await store.createCustomCategoryRule(alice.id, {
        name: word,
        promptText: word,
      });
      outcomes.push(await categorizer.backfillRule(alice.id, rule));
    }
    expect(outcomes).toEqual(["started", "started", "started", "rate_limited"]);
    await categorizer.idle();

    const topics = await loadStoryTopics(store, {
      accountId: alice.id,
      itemIds: [40_001_008],
      includeScores: true,
    });
    const names = topics
      .get(40_001_008)
      ?.categoryScores.map((score) => score.name);
    expect(names).toContain("postgres");
    expect(names).not.toContain("satellite");
  });
});

test("story topics never carry the excerpt or another account's categories", async () => {
  const { categorizer, store } = setup();
  const alice = await account(store);
  await store.createCustomCategoryRule(alice.id, {
    name: "Private interest",
    promptText: "postgresql",
  });
  await categorizer.runCycle();
  const topics = await loadStoryTopics(store, {
    accountId: null,
    itemIds: [40_001_008],
    includeScores: true,
    minProbability: 0,
  });
  const serialized = JSON.stringify([...topics]);
  expect(serialized).not.toContain("Private interest");
  expect(serialized).not.toContain("wraparound");
  expect(serialized).toContain("gift link");
});
