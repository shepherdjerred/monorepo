import { TestWorkflowEnvironment } from "@temporalio/testing";
import { expect, test } from "vitest";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { runWorkflowWithActivityWorker } from "#workflows/test-support.ts";
import { runStormFountainReconciliationWorkflow } from "./storm-seasonal-fountain.ts";

test("reconciles through the Storm worker, and surfaces a drift as a workflow failure", async () => {
  const environment = await TestWorkflowEnvironment.createTimeSkipping();
  let result: "RESTORED" | "DRIFT" = "RESTORED";
  try {
    await runWorkflowWithActivityWorker(environment, {
      activityTaskQueue: TASK_QUEUES.MINING_RESET,
      workflowPath: new URL("../index.ts", import.meta.url).pathname,
      activities: { reconcileStormFountain: async () => result },
      execute: async () => {
        const run = () =>
          environment.client.workflow.execute(
            runStormFountainReconciliationWorkflow,
            {
              args: [],
              taskQueue: TASK_QUEUES.WORKFLOWS,
              workflowId: `test-storm-fountain-${result}`,
            },
          );
        await expect(run()).resolves.toBe("RESTORED");
        result = "DRIFT";
        await expect(run()).rejects.toMatchObject({
          cause: {
            message:
              "Spawn Town fountain differs from the reviewed fountain and lantern states",
            nonRetryable: true,
          },
        });
      },
    });
  } finally {
    await environment.teardown();
  }
}, 60_000);
