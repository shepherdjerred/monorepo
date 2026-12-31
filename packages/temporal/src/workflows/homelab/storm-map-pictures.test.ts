import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker, type WorkerOptions } from "@temporalio/worker";
import { expect, test } from "vitest";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

/** Runs the workflow against an Activity that answers `statuses` in turn. */
async function runWith(statuses: string[]) {
  const temporal = await TestWorkflowEnvironment.createTimeSkipping();
  try {
    const worker = (options: WorkerOptions) =>
      Worker.create({ connection: temporal.nativeConnection, ...options });
    const activities = await worker({
      taskQueue: TASK_QUEUES.INFRA,
      activities: {
        drawStormMapPictures: async () => ({ status: statuses.shift() }),
      },
    });
    const workflows = await worker({
      taskQueue: TASK_QUEUES.WORKFLOWS,
      workflowBundle: await workflowBundleFor(
        new URL("../index.ts", import.meta.url).pathname,
      ),
    });
    const started = temporal.client.workflow.execute("runStormMapPictures", {
      workflowId: `storm-map-pictures-${crypto.randomUUID()}`,
      taskQueue: TASK_QUEUES.WORKFLOWS,
    });
    const result: unknown = await activities.runUntil(
      workflows.runUntil(started),
    );
    return result;
  } finally {
    await temporal.teardown();
  }
}

test("waits for the server to come back and finishes", async () => {
  const statuses = ["stopped", "completed"];
  expect(await runWith(statuses)).toEqual({ status: "completed" });
  expect(statuses).toEqual([]);
}, 60_000);

test("leaves the rest for tomorrow after three tries", async () => {
  const statuses = ["stopped", "stopped", "stopped", "completed"];
  expect(await runWith(statuses)).toEqual({ status: "stopped" });
  expect(statuses).toEqual(["completed"]);
}, 60_000);
