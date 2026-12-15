import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { ApplicationFailure, Context, heartbeat } from "@temporalio/activity";
import { WorkflowFailedError } from "@temporalio/client";
import { expect } from "vitest";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  createWorkflowTestWorker,
  replayWorkflowHistory,
} from "#workflows/test-support.ts";

export type NativeProofScenario =
  | "long-hash"
  | "failure"
  | "cancel"
  | "lost-ack";

async function executeProofFileActivity(
  scenario: NativeProofScenario,
  state: {
    entered: PromiseWithResolvers<undefined>;
    release: PromiseWithResolvers<undefined>;
    markApplied: (value: boolean) => void;
  },
): Promise<void> {
  state.entered.resolve(undefined);
  if (scenario === "failure" || scenario === "lost-ack") {
    state.markApplied(scenario === "lost-ack");
    throw ApplicationFailure.create({
      message: "Synthetic failure",
      nonRetryable: true,
    });
  }
  if (scenario === "cancel") {
    while (!Context.current().cancellationSignal.aborted) {
      heartbeat({ phase: "native-fixture-hash" });
      await Context.current().sleep(25);
    }
    await Context.current().cancelled;
  }
  await state.release.promise;
  state.markApplied(true);
}

export async function assertNativeProofScenario(config: {
  scenario: NativeProofScenario;
  workflowsPath: string;
  workflowName: string;
  observeActivityName: string;
  applyActivityName: string;
}): Promise<void> {
  const { scenario } = config;
  const environment = await TestWorkflowEnvironment.createTimeSkipping();
  const entered = Promise.withResolvers<undefined>();
  const refreshed = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  let observed = 0;
  let applied = false;
  const finished: string[] = [];
  const workflowWorker = await createWorkflowTestWorker(
    environment,
    config.workflowsPath,
  );
  const networkWorker = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue: TASK_QUEUES.MEDIA_NETWORK,
    activities: {
      [config.observeActivityName]: () => {
        if (++observed >= 2) refreshed.resolve(undefined);
        return Promise.resolve();
      },
      nativeRecoveryState() {
        return Promise.resolve({
          state: applied ? "applied" : "applying",
          applied,
        });
      },
      finishMediaOperation(input: { status: string }) {
        finished.push(input.status);
        return Promise.resolve();
      },
    },
  });
  const fileWorker = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue: TASK_QUEUES.MEDIA_FILES,
    maxHeartbeatThrottleInterval: 100,
    activities: {
      [config.applyActivityName]: () =>
        executeProofFileActivity(scenario, {
          entered,
          release,
          markApplied: (value) => {
            applied = value;
          },
        }),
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
        args: [{ operationId: "operation", planId: "plan" }],
      },
    );
    await workflowWorker.runUntil(async () => {
      await entered.promise;
      if (scenario === "long-hash") {
        await environment.sleep("31 seconds");
        await refreshed.promise;
        release.resolve(undefined);
      }
      if (scenario === "cancel") await handle.cancel();
      await (scenario === "failure" || scenario === "cancel"
        ? expect(handle.result()).rejects.toBeInstanceOf(WorkflowFailedError)
        : handle.result());
    });
    const succeeded = scenario === "long-hash" || scenario === "lost-ack";
    expect(finished).toEqual([succeeded ? "completed" : "reconciling"]);
    expect(applied).toBe(succeeded);
    if (scenario === "long-hash") expect(observed).toBeGreaterThanOrEqual(2);
    await replayWorkflowHistory(config.workflowsPath, handle);
  } finally {
    release.resolve(undefined);
    networkWorker.shutdown();
    fileWorker.shutdown();
    await Promise.all([networkRun, fileRun]);
    await environment.teardown();
  }
}
