import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { expect, test } from "vitest";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

const workflowsPath = new URL("../index.ts", import.meta.url).pathname;

test.each(["completed", "disabled", "retry"] as const)(
  "capacity %s uses the media-files queue, bounded attempts, and replays cleanly",
  async (mode) => {
    const environment = await TestWorkflowEnvironment.createTimeSkipping();
    let sampled = 0;
    const workflow = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue: TASK_QUEUES.WORKFLOWS,
      workflowBundle: await workflowBundleFor(workflowsPath),
    });
    const files = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue: TASK_QUEUES.MEDIA_FILES,
      activities: {
        sampleMediaCapacity: () => {
          sampled++;
          if (mode === "retry" && sampled === 1)
            throw new Error("Lost fixture acknowledgment");
          return Promise.resolve(
            mode === "disabled"
              ? { status: "disabled", sampled: 0, unavailable: 0 }
              : { status: "completed", sampled: 2, unavailable: 0 },
          );
        },
      },
    });
    const running = [files.run()];
    try {
      const handle = await environment.client.workflow.start(
        "observeMediaCapacityWorkflow",
        { workflowId: crypto.randomUUID(), taskQueue: TASK_QUEUES.WORKFLOWS },
      );
      const result = await workflow.runUntil(handle.result());
      expect(sampled).toBe(mode === "retry" ? 2 : 1);
      expect(result).toEqual(
        mode === "disabled"
          ? { status: "disabled", sampled: 0, unavailable: 0 }
          : { status: "completed", sampled: 2, unavailable: 0 },
      );
      await Worker.runReplayHistory(
        { workflowBundle: await workflowBundleFor(workflowsPath) },
        await handle.fetchHistory(),
      );
    } finally {
      files.shutdown();
      await Promise.all(running);
      await environment.teardown();
    }
  },
  60_000,
);
