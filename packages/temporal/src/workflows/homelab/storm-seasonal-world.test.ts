import { TestWorkflowEnvironment } from "@temporalio/testing";
import { expect, test } from "vitest";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { runWorkflowWithActivityWorker } from "#workflows/test-support.ts";
import { runStormSeasonalWorldReconciliationWorkflow } from "./storm-seasonal-world.ts";

test("reconciles seasonal world overlays through the Storm worker, and surfaces drift as a workflow failure", async () => {
  const environment = await TestWorkflowEnvironment.createTimeSkipping();
  let result: "RESTORED" | "DRIFT" = "RESTORED";
  try {
    await runWorkflowWithActivityWorker(environment, {
      activityTaskQueue: TASK_QUEUES.MINING_RESET,
      workflowPath: new URL("../index.ts", import.meta.url).pathname,
      activities: { reconcileStormSeasonalWorld: async () => result },
      execute: async () => {
        const run = () =>
          environment.client.workflow.execute(
            runStormSeasonalWorldReconciliationWorkflow,
            {
              args: [],
              taskQueue: TASK_QUEUES.WORKFLOWS,
              workflowId: `test-storm-seasonal-world-${result}`,
            },
          );
        await expect(run()).resolves.toBe("RESTORED");
        result = "DRIFT";
        await expect(run()).rejects.toMatchObject({
          cause: {
            message:
              "Spawn seasonal world overlay differs from the reviewed overlay and baseline states",
            nonRetryable: true,
          },
        });
      },
    });
  } finally {
    await environment.teardown();
  }
}, 60_000);
