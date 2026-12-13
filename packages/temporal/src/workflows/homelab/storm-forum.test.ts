import { fileURLToPath } from "node:url";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { expect, test } from "vitest";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

test("replays the previous workflow and retries import without repeating housekeeping", async () => {
  const environment = await TestWorkflowEnvironment.createTimeSkipping();
  try {
    const oldBundle = await workflowBundleFor(
      fileURLToPath(
        new URL("fixtures/storm-forum-before-import.ts", import.meta.url),
      ),
    );
    const currentBundle = await workflowBundleFor(
      fileURLToPath(new URL("../index.ts", import.meta.url)),
    );
    let maintenance = 0;
    let imports = 0;
    const createActivityWorker = () =>
      Worker.create({
        connection: environment.nativeConnection,
        taskQueue: TASK_QUEUES.STORM_FORUM_PROD,
        activities: {
          maintainStormForum: () => {
            maintenance++;
          },
          importStormForumErrors: () => {
            imports++;
            if (imports === 1) throw new Error("failed");
          },
        },
      });
    const oldWorker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue: TASK_QUEUES.WORKFLOWS,
      workflowBundle: oldBundle,
    });
    const oldId = `forum-old-${crypto.randomUUID()}`;
    const oldActivityWorker = await createActivityWorker();
    await oldActivityWorker.runUntil(
      oldWorker.runUntil(
        environment.client.workflow.execute("maintainStormForumWorkflow", {
          workflowId: oldId,
          taskQueue: TASK_QUEUES.WORKFLOWS,
          args: ["prod"],
        }),
      ),
    );
    const history = await environment.client.workflow
      .getHandle(oldId)
      .fetchHistory();
    await Worker.runReplayHistory(
      { workflowBundle: currentBundle },
      history,
      oldId,
    );
    const currentWorker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue: TASK_QUEUES.WORKFLOWS,
      workflowBundle: currentBundle,
    });
    const currentActivityWorker = await createActivityWorker();
    await currentActivityWorker.runUntil(
      currentWorker.runUntil(
        environment.client.workflow.execute("maintainStormForumWorkflow", {
          workflowId: `forum-new-${crypto.randomUUID()}`,
          taskQueue: TASK_QUEUES.WORKFLOWS,
          args: ["prod"],
        }),
      ),
    );
    expect(maintenance).toBe(2);
    expect(imports).toBe(2);
  } finally {
    await environment.teardown();
  }
}, 60_000);
