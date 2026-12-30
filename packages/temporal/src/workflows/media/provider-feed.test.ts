import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { Context } from "@temporalio/activity";
import { expect, test } from "vitest";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

const workflowsPath = new URL("provider-feed.ts", import.meta.url).pathname;

test("matchProviderFeedSourceWorkflow retries transient provider blips up to 5 attempts with backoff and replays", async () => {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  const attempts: number[] = [];
  const finishes: unknown[] = [];
  const workflowBundle = await workflowBundleFor(workflowsPath);
  const workflows = await Worker.create({
    connection: env.nativeConnection,
    taskQueue: TASK_QUEUES.WORKFLOWS,
    workflowBundle,
  });
  const network = await Worker.create({
    connection: env.nativeConnection,
    taskQueue: TASK_QUEUES.MEDIA_NETWORK,
    activities: {
      matchProviderFeedSource: () => {
        const attempt = Context.current().info.attempt;
        attempts.push(attempt);
        if (attempt < 4) {
          throw new Error(`Transient provider blip #${String(attempt)}`);
        }
        return Promise.resolve({
          status: "processed" as const,
          processed: 3,
          nextCursor: null,
        });
      },
      finishMediaOperation: (payload: unknown) => {
        finishes.push(payload);
        return Promise.resolve();
      },
    },
  });
  const runNetwork = network.run();
  try {
    const operationId = crypto.randomUUID();
    const handle = await env.client.workflow.start(
      "matchProviderFeedSourceWorkflow",
      {
        workflowId: crypto.randomUUID(),
        taskQueue: TASK_QUEUES.WORKFLOWS,
        args: [
          {
            schemaVersion: 1,
            operationId,
            sourceId: crypto.randomUUID(),
            cursor: null,
          },
        ],
      },
    );
    await workflows.runUntil(handle.result());
    expect(attempts).toEqual([1, 2, 3, 4]);
    expect(finishes).toEqual([
      { operationId, status: "completed", reason: null },
    ]);
    const history = await handle.fetchHistory();
    const scheduled = history.events?.find(
      (event) =>
        event.activityTaskScheduledEventAttributes?.activityType?.name ===
        "matchProviderFeedSource",
    )?.activityTaskScheduledEventAttributes;
    expect(scheduled?.retryPolicy?.maximumAttempts).toBe(5);
    expect(
      Number(scheduled?.retryPolicy?.initialInterval?.seconds?.toString()),
    ).toBe(5);
    expect(scheduled?.retryPolicy?.backoffCoefficient).toBe(2);
    expect(Number(scheduled?.scheduleToCloseTimeout?.seconds?.toString())).toBe(
      600,
    );
    await Worker.runReplayHistory({ workflowBundle }, history);
  } finally {
    network.shutdown();
    await runNetwork;
    await env.teardown();
  }
}, 60_000);
