import { Context } from "@temporalio/activity";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { WorkflowFailedError, type WorkflowHandle } from "@temporalio/client";
import { setTimeout } from "node:timers/promises";
import { expect } from "vitest";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

export type RetentionTestEffect = "quarantine" | "purge";
export type RetentionTestMode =
  | "success"
  | "provider_failure"
  | "intent_changed"
  | "cancelled"
  | "completion_obsolete";

export type RetentionScenarioResult = {
  result: unknown;
  observations: number;
  fileCalls: number;
  effects: number;
  elapsed: number;
  cancelled: boolean;
  finishes: string[];
};

export function assertLongRetentionSuccess(
  result: RetentionScenarioResult,
): void {
  expect(result.result).toEqual({ status: "completed" });
  expect(result.fileCalls).toBe(1);
  expect(result.effects).toBe(1);
  expect(result.elapsed).toBeGreaterThan(60_000);
  expect(result.observations).toBeGreaterThanOrEqual(4);
  expect(result.finishes).toEqual(["completed"]);
}

export async function runMediaRetentionScenario(config: {
  effect: RetentionTestEffect;
  mode: RetentionTestMode;
  workflowsPath: string;
  workflowName: string;
  workflowArg: unknown;
  decisionId: string;
  evaluateActivityName: string;
  quarantineActivityName: string;
  purgeActivityName: string;
  assertEvaluateInput?: (input: unknown) => void;
  assertFileInput?: (input: unknown) => void;
  extraNetworkActivities?: (state: {
    getEffects: () => number;
    getFinishes: () => readonly string[];
  }) => Record<string, (...args: never[]) => unknown>;
}): Promise<RetentionScenarioResult> {
  const { effect, mode } = config;
  const environment = await TestWorkflowEnvironment.createTimeSkipping();
  const entered = Promise.withResolvers<Context>();
  const release = Promise.withResolvers<undefined>();
  const state = {
    observations: 0,
    observedAt: 0,
    fileCalls: 0,
    effects: 0,
    elapsed: 0,
    cancelled: false,
    completed: false,
  };
  const finishes: string[] = [];

  const evaluate = async (input: unknown) => {
    config.assertEvaluateInput?.(input);
    state.observations++;
    state.observedAt = await environment.currentTimeMs();
    if (mode === "provider_failure" && state.observations > 1)
      throw new Error("Fixture provider unavailable");
    return {
      status: state.completed
        ? "complete"
        : mode === "intent_changed" && state.observations > 1
          ? "obsolete"
          : effect,
      decisionId: config.decisionId,
      reason: null,
      wakeAt: null,
    };
  };

  const fileEffect = async (input: unknown) => {
    config.assertFileInput?.(input);
    state.fileCalls++;
    const context = Context.current();
    const start = await environment.currentTimeMs();
    context.heartbeat("verification-started");
    entered.resolve(context);
    try {
      await Promise.race([release.promise, context.cancelled]);
      const now = await environment.currentTimeMs();
      state.elapsed = now - start;
      expect(now - state.observedAt).toBeLessThan(60_000);
      state.effects++;
      state.completed = true;
      return { status: effect === "purge" ? "purged" : "quarantined" };
    } catch (error) {
      state.cancelled = true;
      throw error;
    }
  };

  const workflowBundle = await workflowBundleFor(config.workflowsPath);
  const workflowWorker = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue: TASK_QUEUES.WORKFLOWS,
    workflowBundle,
  });
  const networkWorker = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue: TASK_QUEUES.MEDIA_NETWORK,
    activities: {
      [config.evaluateActivityName]: evaluate,
      ...config.extraNetworkActivities?.({
        getEffects: () => state.effects,
        getFinishes: () => finishes,
      }),
      finishMediaOperation: (input: { status: string }) => {
        finishes.push(input.status);
      },
    },
  });
  const fileWorker = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue: TASK_QUEUES.MEDIA_FILES,
    maxHeartbeatThrottleInterval: 1,
    activities: {
      [config.quarantineActivityName]: fileEffect,
      [config.purgeActivityName]: fileEffect,
    },
  });
  const networkRun = networkWorker.run();
  const fileRun = fileWorker.run();
  try {
    const handle = await environment.client.workflow.start(
      config.workflowName,
      {
        workflowId: crypto.randomUUID(),
        taskQueue: TASK_QUEUES.WORKFLOWS,
        args: [config.workflowArg],
      },
    );
    const result = await driveRetentionHeartbeatLoop(
      environment,
      workflowWorker,
      handle,
      { mode, entered, release },
    );
    const settledObservations = state.observations;
    await environment.sleep("1 minute");
    expect(state.observations).toBe(settledObservations);
    await Worker.runReplayHistory(
      { workflowBundle },
      await handle.fetchHistory(),
    );
    return {
      result,
      observations: state.observations,
      fileCalls: state.fileCalls,
      effects: state.effects,
      elapsed: state.elapsed,
      cancelled: state.cancelled,
      finishes,
    };
  } finally {
    release.resolve(undefined);
    networkWorker.shutdown();
    fileWorker.shutdown();
    await Promise.all([networkRun, fileRun]);
    await environment.teardown();
  }
}

async function driveRetentionHeartbeatLoop(
  environment: TestWorkflowEnvironment,
  workflowWorker: Worker,
  handle: Pick<WorkflowHandle, "cancel" | "result">,
  options: {
    mode: RetentionTestMode;
    entered: PromiseWithResolvers<Context>;
    release: PromiseWithResolvers<undefined>;
  },
): Promise<unknown> {
  return workflowWorker.runUntil(async () => {
    const activity = await options.entered.promise;
    if (options.mode === "cancelled") await handle.cancel();
    const succeeds =
      options.mode === "success" || options.mode === "completion_obsolete";
    for (let step = 0; step < (succeeds ? 7 : 4); step++) {
      activity.heartbeat("verification-in-progress");
      await setTimeout(10);
      await environment.sleep("10 seconds");
      await setTimeout(10);
    }
    if (succeeds) options.release.resolve(undefined);
    try {
      const completedResult: unknown = await handle.result();
      return completedResult;
    } catch (error) {
      if (
        options.mode !== "cancelled" ||
        !(error instanceof WorkflowFailedError)
      )
        throw error;
      return { cancelled: true };
    }
  });
}
