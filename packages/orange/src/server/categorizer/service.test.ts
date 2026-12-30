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
import {
  INITIAL_THROTTLE_BACKOFF_MS,
  MAX_THROTTLE_BACKOFF_MS,
} from "./backoff.ts";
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
  readonly now?: () => Date;
}) {
  const store = new MemoryHnStore();
  const evaluate = vi.fn(options?.evaluate ?? fixtureEvaluator);
  const reportError = vi.fn();
  const metrics = createHnMetrics();
  const categorizer = createCategorizer({
    store,
    upstream: createFixtureHnUpstream(),
    behavior: options?.behavior ?? behavior(),
    resolver: createFixtureContentResolver(),
    evaluate,
    metrics,
    reportError,
    now: options?.now,
  });
  return { store, evaluate, reportError, metrics, categorizer };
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
    const summary = await categorizer.runCycle();
    expect(summary.skippedByBackoff).toBe(true);
    expect(evaluate.mock.calls.length).toBeLessThanOrEqual(4);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(await store.getMonthlyLlmSpendUsd(currentUtcMonthKey())).toBe(
      evaluate.mock.calls.length * 0.5,
    );
  });
});

function createThrottleError(): EvaluationError {
  return new EvaluationError("budget_exceeded (429)", {
    throttled: true,
    usage: null,
    cause: null,
  });
}

describe("categorization throttle backoff", () => {
  test("skips cycles during cross-cycle backoff, doubles exponentially up to 60m, and resets on recovery", async () => {
    let clockMs = Date.parse("2026-12-30T00:00:00.000Z");
    let throttled = true;

    const { categorizer, evaluate, reportError, metrics, store } = setup({
      now: () => new Date(clockMs),
      evaluate: (input) =>
        throttled
          ? Promise.reject(createThrottleError())
          : fixtureEvaluator(input),
    });

    // Cycle 1: hits throttling, engages 5m backoff, reports error once, pauses backfills.
    const first = await categorizer.runCycle();
    expect(first.skippedByBackoff).toBe(true);
    expect(first.evaluatedStories).toBe(0);
    expect(reportError).toHaveBeenCalledTimes(1);
    const callsAfterFirst = evaluate.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);
    expect(callsAfterFirst).toBeLessThanOrEqual(4);
    expect(await metrics.register.metrics()).toContain(
      'orange_categorization_backoff_active{service="orange"} 1',
    );

    const alice = await account(store);
    const customRule = await store.createCustomCategoryRule(alice.id, {
      name: "Rust",
      promptText: "rust",
    });
    expect(await categorizer.backfillRule(alice.id, customRule)).toBe("paused");

    // Cycle 2 (4m59s later): still within 5m backoff -> skips cleanly with zero gateway/reportError calls.
    clockMs += INITIAL_THROTTLE_BACKOFF_MS - 1000;
    const skipped = await categorizer.runCycle();
    expect(skipped).toMatchObject({
      skippedByBackoff: true,
      scannedStories: 0,
      evaluatedStories: 0,
    });
    expect(evaluate.mock.calls.length).toBe(callsAfterFirst);
    expect(reportError).toHaveBeenCalledTimes(1);

    // Verify exponential backoff progression: 5m -> 10m -> 20m -> 40m -> 60m cap.
    // Each expired probe sends at most 1 evaluation call and never spams reportError.
    const expectedWindowsMs = [
      INITIAL_THROTTLE_BACKOFF_MS,
      INITIAL_THROTTLE_BACKOFF_MS * 2,
      INITIAL_THROTTLE_BACKOFF_MS * 4,
      INITIAL_THROTTLE_BACKOFF_MS * 8,
      MAX_THROTTLE_BACKOFF_MS,
    ];
    let lastCalls = callsAfterFirst;
    // Advance the remaining 1s to expire window 1 (5m), then step through each doubled window.
    clockMs += 1000;
    for (const nextWindowMs of expectedWindowsMs.slice(1)) {
      const probe = await categorizer.runCycle();
      expect(probe.skippedByBackoff).toBe(true);
      expect(evaluate.mock.calls.length).toBe(lastCalls + 1);
      expect(reportError).toHaveBeenCalledTimes(1);
      lastCalls = evaluate.mock.calls.length;

      // Just before the doubled window expires, cycle must still skip cleanly.
      clockMs += nextWindowMs - 1000;
      const midSkip = await categorizer.runCycle();
      expect(midSkip.skippedByBackoff).toBe(true);
      expect(evaluate.mock.calls.length).toBe(lastCalls);

      // Expire the window for the next probe.
      clockMs += 1000;
    }

    // Recovery: upstream becomes healthy after backoff expires -> probe succeeds,
    // resets circuit-breaker immediately, and evaluates all stories in the same cycle.
    throttled = false;
    const recovered = await categorizer.runCycle();
    expect(recovered.skippedByBackoff).toBe(false);
    expect(recovered.evaluatedStories).toBe(recovered.scannedStories);
    expect(recovered.scoresWritten).toBeGreaterThan(0);
    expect(await metrics.register.metrics()).toContain(
      'orange_categorization_backoff_active{service="orange"} 0',
    );
    expect(reportError).toHaveBeenCalledTimes(1);

    // Subsequent new throttle incident starts fresh at 5m and reports error once again.
    const bob = await account(store, "bob");
    await store.createCustomCategoryRule(bob.id, {
      name: "Wasm",
      promptText: "webassembly",
    });
    throttled = true;
    const reThrottled = await categorizer.runCycle();
    expect(reThrottled.skippedByBackoff).toBe(true);
    expect(reportError).toHaveBeenCalledTimes(2);

    const callsAfterReThrottle = evaluate.mock.calls.length;
    clockMs += INITIAL_THROTTLE_BACKOFF_MS;
    const freshProbe = await categorizer.runCycle();
    expect(freshProbe.skippedByBackoff).toBe(true);
    expect(evaluate.mock.calls.length).toBe(callsAfterReThrottle + 1);
  });

  test("non-throttled outages still throw and do not engage throttle backoff", async () => {
    const { categorizer, evaluate, reportError } = setup({
      evaluate: () => Promise.reject(new Error("upstream 500")),
    });
    // Cycle 1 enriches stories; cycle 2 has nothing left to enrich so all-failure throws.
    await categorizer.runCycle();
    await expect(categorizer.runCycle()).rejects.toThrow("upstream 500");
    expect(evaluate.mock.calls.length).toBeGreaterThan(4);
    expect(reportError).toHaveBeenCalled();
  });
});

describe("categorization throttle backoff edge cases", () => {
  test("continues exponential backoff without resetting when probe succeeds but drain throttles", async () => {
    let clockMs = Date.parse("2026-12-30T00:00:00.000Z");
    let phase: "throttle-all" | "probe-ok-then-throttle" = "throttle-all";
    let probeCalls = 0;

    const { categorizer, evaluate, reportError } = setup({
      now: () => new Date(clockMs),
      evaluate: (input) => {
        if (phase === "throttle-all") {
          return Promise.reject(createThrottleError());
        }
        probeCalls += 1;
        if (probeCalls === 1) {
          return fixtureEvaluator(input);
        }
        return Promise.reject(createThrottleError());
      },
    });

    // Cycle 1 engages 5m backoff (consecutiveCycles = 1).
    const first = await categorizer.runCycle();
    expect(first.skippedByBackoff).toBe(true);
    expect(reportError).toHaveBeenCalledTimes(1);

    // After 5m, probe story 1 succeeds, then drain hits throttling.
    // Must continue progression to 10m (consecutiveCycles = 2), NOT reset to 5m.
    clockMs += INITIAL_THROTTLE_BACKOFF_MS;
    phase = "probe-ok-then-throttle";
    const partial = await categorizer.runCycle();
    expect(partial.skippedByBackoff).toBe(true);
    expect(partial.evaluatedStories).toBe(1);
    expect(reportError).toHaveBeenCalledTimes(1);

    // At +6m (past 5m but within 10m), cycle must still be backed off.
    const callsAfterPartial = evaluate.mock.calls.length;
    clockMs += INITIAL_THROTTLE_BACKOFF_MS + 60_000;
    const stillBackedOff = await categorizer.runCycle();
    expect(stillBackedOff.skippedByBackoff).toBe(true);
    expect(stillBackedOff.scannedStories).toBe(0);
    expect(evaluate.mock.calls.length).toBe(callsAfterPartial);
  });

  test("stays in probe mode if a probe cycle ends before any LLM evaluation succeeds", async () => {
    let clockMs = Date.parse("2026-12-30T00:00:00.000Z");
    let throttled = false;

    const { categorizer, evaluate, metrics, store } = setup({
      now: () => new Date(clockMs),
      evaluate: (input) =>
        throttled
          ? Promise.reject(createThrottleError())
          : fixtureEvaluator(input),
    });

    // Score all current stories so subsequent cycles have nothing to evaluate.
    await categorizer.runCycle();

    // Add a custom rule and throttle on the next cycle to enter 5m backoff.
    const alice = await account(store);
    const rule = await store.createCustomCategoryRule(alice.id, {
      name: "Compilers",
      promptText: "compilers",
    });
    throttled = true;
    const engaged = await categorizer.runCycle();
    expect(engaged.skippedByBackoff).toBe(true);

    // Delete the rule so the probe cycle finds zero missing predicates to evaluate.
    await store.deleteCustomCategoryRule(alice.id, rule.id);
    clockMs += INITIAL_THROTTLE_BACKOFF_MS;
    const emptyProbe = await categorizer.runCycle();
    expect(emptyProbe.evaluatedStories).toBe(0);
    expect(await metrics.register.metrics()).toContain(
      'orange_categorization_backoff_active{service="orange"} 1',
    );

    // Add another rule; next cycle must still probe with a single call, not full concurrency.
    await store.createCustomCategoryRule(alice.id, {
      name: "OS",
      promptText: "operating systems",
    });
    const callsBeforeNextProbe = evaluate.mock.calls.length;
    const stillProbing = await categorizer.runCycle();
    expect(stillProbing.skippedByBackoff).toBe(true);
    expect(evaluate.mock.calls.length).toBe(callsBeforeNextProbe + 1);
  });

  test("concurrent backfill worker success after a throttled sibling does not clear backoff", async () => {
    const clockMs = Date.parse("2026-12-30T00:00:00.000Z");
    let releaseSlowWorker: (() => void) | undefined;
    const slowWorkerGate = new Promise<void>((resolve) => {
      releaseSlowWorker = resolve;
    });
    let markSlowStarted: (() => void) | undefined;
    const slowWorkerStarted = new Promise<void>((resolve) => {
      markSlowStarted = resolve;
    });
    let markThrottled: (() => void) | undefined;
    const siblingThrottled = new Promise<void>((resolve) => {
      markThrottled = resolve;
    });
    let backfillEvalIndex = 0;
    let inBackfill = false;

    const { categorizer, evaluate, reportError, store } = setup({
      now: () => new Date(clockMs),
      evaluate: async (input) => {
        if (!inBackfill) return fixtureEvaluator(input);
        backfillEvalIndex += 1;
        if (backfillEvalIndex === 1) {
          markSlowStarted?.();
          await slowWorkerGate;
          return fixtureEvaluator(input);
        }
        throw createThrottleError();
      },
    });
    reportError.mockImplementationOnce(() => {
      markThrottled?.();
    });

    await categorizer.runCycle();
    const alice = await account(store);
    const rule = await store.createCustomCategoryRule(alice.id, {
      name: "Distributed",
      promptText: "distributed systems",
    });

    inBackfill = true;
    expect(await categorizer.backfillRule(alice.id, rule)).toBe("started");
    await Promise.all([slowWorkerStarted, siblingThrottled]);
    // Now let the slower in-flight worker resolve successfully.
    releaseSlowWorker?.();
    await categorizer.idle();

    // Backoff engaged by worker 2 must remain active for the next cycle.
    const callsAfterBackfill = evaluate.mock.calls.length;
    const nextCycle = await categorizer.runCycle();
    expect(nextCycle.skippedByBackoff).toBe(true);
    expect(nextCycle.scannedStories).toBe(0);
    expect(evaluate.mock.calls.length).toBe(callsAfterBackfill);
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
