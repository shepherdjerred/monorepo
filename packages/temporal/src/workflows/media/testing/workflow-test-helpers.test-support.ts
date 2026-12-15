import type { WorkflowHandle } from "@temporalio/client";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { createWorkflowTestWorker } from "#workflows/test-support.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

export function recordMediaFinalize(calls: string[]): () => Promise<void> {
  return () => {
    calls.push("finalize");
    return Promise.resolve();
  };
}

export function recordMediaFinish(
  calls: string[],
  validate?: (value: {
    operationId: string;
    status: string;
    reason: string | null;
  }) => void,
): (value: {
  operationId: string;
  status: string;
  reason: string | null;
}) => Promise<void> {
  return (value) => {
    validate?.(value);
    calls.push(`finish:${value.status}:${String(value.reason)}`);
    return Promise.resolve();
  };
}

async function withMediaTestWorkers<T>(
  environment: TestWorkflowEnvironment,
  workflowsPath: string,
  activityWorkers: readonly Worker[],
  run: (workflowWorker: Worker) => Promise<T>,
): Promise<T> {
  const workflowWorker = await createWorkflowTestWorker(
    environment,
    workflowsPath,
  );
  const running = activityWorkers.map((worker) => worker.run());
  try {
    return await run(workflowWorker);
  } finally {
    for (const worker of activityWorkers) worker.shutdown();
    await Promise.all(running);
    await environment.teardown();
  }
}

export async function runMediaWorkflowWithReplay<TResult>(config: {
  environment: TestWorkflowEnvironment;
  workflowsPath: string;
  replayWorkflowsPath?: string;
  workflowName: string;
  workflowId?: string;
  args: unknown[];
  activityWorkers: readonly Worker[];
  drive: (workflowWorker: Worker, handle: WorkflowHandle) => Promise<TResult>;
  assertHistory?: (
    history: Awaited<ReturnType<WorkflowHandle["fetchHistory"]>>,
  ) => void;
}): Promise<{
  result: TResult;
  history: Awaited<ReturnType<WorkflowHandle["fetchHistory"]>>;
}> {
  return withMediaTestWorkers(
    config.environment,
    config.workflowsPath,
    config.activityWorkers,
    async (workflowWorker) => {
      const handle = await config.environment.client.workflow.start(
        config.workflowName,
        {
          workflowId: config.workflowId ?? crypto.randomUUID(),
          taskQueue: TASK_QUEUES.WORKFLOWS,
          args: config.args,
        },
      );
      const result = await config.drive(workflowWorker, handle);
      const history = await handle.fetchHistory();
      config.assertHistory?.(history);
      await Worker.runReplayHistory(
        {
          workflowBundle: await workflowBundleFor(
            config.replayWorkflowsPath ?? config.workflowsPath,
          ),
        },
        history,
      );
      return { result, history };
    },
  );
}
