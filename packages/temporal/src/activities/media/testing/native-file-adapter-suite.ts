import { Context } from "@temporalio/activity";
import { MockActivityEnvironment } from "@temporalio/testing";
import { CancelledFailure } from "@temporalio/common";
import { afterEach, expect, test, vi } from "vitest";
import { QUEUE_WORKER_DEFINITIONS } from "#worker-config";

const OPERATION_NAMES = ["prepare", "apply", "effect"] as const;
export type NativeFileOperationName = (typeof OPERATION_NAMES)[number];

type NativeFileExecutionBase = {
  expiresAtMs: number;
  signal: AbortSignal;
  assertActive: () => void;
};

export type NativeFileAdapterSuiteConfig<
  Execution extends NativeFileExecutionBase,
  Activities,
  FacetKey extends string,
  Runtime extends {
    nativeFiles: Record<FacetKey, (execution: Execution) => Activities>;
  },
  EffectInput,
> = {
  facetKey: FacetKey;
  effect: EffectInput;
  expectedFailure: Record<string, unknown>;
  expectedExecutionKeys: readonly string[];
  registeredActivities: Record<string, unknown>;
  createAdapter: (load: () => Promise<Runtime>) => Activities;
  createRuntime: (
    consume: (execution: Execution, input: unknown) => Promise<void>,
  ) => Runtime;
  invoke: (
    activities: Activities,
    name: NativeFileOperationName,
    inputs: {
      prepare: { planId: string; operationId: string };
      apply: { planId: string; operationId: string; planHash: string };
      effect: EffectInput;
    },
  ) => Promise<unknown>;
  assertObserved?: (
    execution: Execution,
    expected: { wall: number; monotonic: number },
  ) => void;
};

function createMockEnvironment(at = Date.now()) {
  return new MockActivityEnvironment({
    scheduledTimestampMs: at,
    currentAttemptScheduledTimestampMs: at,
    startToCloseTimeoutMs: 30_000,
    scheduleToCloseTimeoutMs: 120_000,
  });
}

function createGate() {
  let resolve: (() => void) | undefined;
  const wait = new Promise<void>((finish) => {
    resolve = finish;
  });
  return {
    wait,
    release() {
      if (resolve === undefined) throw new Error("Gate was not initialized");
      resolve();
    },
  };
}

export function registerNativeFileAdapterSuite<
  Execution extends NativeFileExecutionBase,
  Activities,
  FacetKey extends string,
  Runtime extends {
    nativeFiles: Record<FacetKey, (execution: Execution) => Activities>;
  },
  EffectInput,
>(
  config: NativeFileAdapterSuiteConfig<
    Execution,
    Activities,
    FacetKey,
    Runtime,
    EffectInput
  >,
): void {
  const prepare = {
    planId: crypto.randomUUID(),
    operationId: crypto.randomUUID(),
  };
  const apply = { ...prepare, planHash: "a".repeat(64) };
  const inputs = { prepare, apply, effect: config.effect };

  afterEach(() => vi.restoreAllMocks());

  test.each(OPERATION_NAMES)(
    "%s uses the pre-lazy monotonic deadline after a backward wall-clock move",
    async (name) => {
      const at = Date.now(),
        start = performance.now();
      const wall = vi.spyOn(Date, "now").mockReturnValue(at);
      const monotonic = vi.spyOn(performance, "now").mockReturnValue(start);
      const env = createMockEnvironment(at);
      const mutation = vi.fn();
      let reached = false;
      const cached = config.createRuntime(async (execution) => {
        reached = true;
        config.assertObserved?.(execution, { wall: at, monotonic: start });
        expect(execution.expiresAtMs).toBe(at + 30_000);
        expect(execution.signal).toBe(env.context.cancellationSignal);
        execution.assertActive();
        await Promise.resolve();
        // Wall time still has 19 seconds left; only the ORIGINAL monotonic
        // deadline rejects. A factory recaptured after lazy load would pass.
        wall.mockReturnValue(at + 11_000);
        monotonic.mockReturnValue(start + 31_000);
        execution.assertActive();
        mutation();
      });
      const load = vi.fn(() => {
        expect(Context.current()).toBe(env.context);
        wall.mockReturnValue(at - 20_000);
        monotonic.mockReturnValue(start + 1000);
        return Promise.resolve(cached);
      });
      const activities = config.createAdapter(load);
      await expect(
        env.run(() => config.invoke(activities, name, inputs)),
      ).rejects.toMatchObject(config.expectedFailure);
      expect(load).toHaveBeenCalledTimes(1);
      expect(reached).toBe(true);
      expect(mutation).not.toHaveBeenCalled();
    },
  );

  test("positive dispatch preserves exact public inputs and forwards one capability to each facet", async () => {
    const consumed: Execution[] = [];
    const seenInputs: unknown[] = [];
    const cached = config.createRuntime(async (execution, input) => {
      execution.assertActive();
      seenInputs.push(input);
      consumed.push(execution);
      await Promise.resolve();
      execution.assertActive();
    });
    const facetCalls: Execution[] = [];
    const originalFacet = cached.nativeFiles[config.facetKey];
    cached.nativeFiles[config.facetKey] = (execution: Execution) => {
      facetCalls.push(execution);
      return originalFacet(execution);
    };
    const activities = config.createAdapter(() => Promise.resolve(cached));
    for (const name of OPERATION_NAMES)
      await createMockEnvironment().run(() =>
        config.invoke(activities, name, inputs),
      );
    expect(seenInputs).toEqual([prepare, apply, config.effect]);
    expect(seenInputs[0]).toBe(prepare);
    expect(seenInputs[1]).toBe(apply);
    expect(seenInputs[2]).toBe(config.effect);
    expect(facetCalls).toHaveLength(3);
    for (const [index, execution] of consumed.entries()) {
      expect(facetCalls[index]).toBe(execution);
      expect(Object.keys(execution).sort()).toEqual(
        config.expectedExecutionKeys,
      );
    }
    expect(new Set(consumed).size).toBe(3);
  });

  test("concurrent invocations share runtime factories but never capabilities or cancellation", async () => {
    const first = createMockEnvironment(),
      second = createMockEnvironment();
    const firstEntered = createGate(),
      secondEntered = createGate(),
      release = createGate();
    const seen: Execution[] = [];
    const effects: AbortSignal[] = [];
    const cached = config.createRuntime(async (execution) => {
      seen.push(execution);
      if (execution.signal === first.context.cancellationSignal)
        firstEntered.release();
      else if (execution.signal === second.context.cancellationSignal)
        secondEntered.release();
      else throw new Error("Unexpected invocation signal");
      await release.wait;
      execution.assertActive();
      effects.push(execution.signal);
    });
    const activities = config.createAdapter(() => Promise.resolve(cached));
    const firstRun = first.run(() =>
      config.invoke(activities, "prepare", inputs),
    );
    const refused = expect(firstRun).rejects.toBeInstanceOf(CancelledFailure);
    const secondRun = second.run(() =>
      config.invoke(activities, "prepare", inputs),
    );
    try {
      await Promise.all([firstEntered.wait, secondEntered.wait]);
      first.cancel();
    } finally {
      release.release();
    }
    await Promise.all([refused, secondRun]);
    expect(seen).toHaveLength(2);
    expect(seen[0]).not.toBe(seen[1]);
    expect(effects).toEqual([second.context.cancellationSignal]);
    expect(Object.keys(cached.nativeFiles)).toEqual([config.facetKey]);
  });

  test("registered Files activities retain the exact adapter functions", () => {
    for (const [name, activity] of Object.entries(
      config.registeredActivities,
    )) {
      const workers = QUEUE_WORKER_DEFINITIONS.filter(
        (worker) => worker.kind === "activity" && name in worker.activities,
      );
      expect(workers.map((worker) => worker.role)).toEqual(["media-files"]);
      for (const worker of workers) {
        if (worker.kind !== "activity")
          throw new Error("Activity worker missing");
        expect(
          Object.entries(worker.activities).find(([key]) => key === name)?.[1],
        ).toBe(activity);
      }
    }
  });
}
