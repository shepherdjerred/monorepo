import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { expect, test } from "vitest";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

/** Run one Streambot Workflow against fake Activities, then replay its recorded history. */
async function runAndReplay(
  workflowType: string,
  activities: Record<string, () => unknown>,
): Promise<unknown> {
  const environment = await TestWorkflowEnvironment.createTimeSkipping();
  try {
    const common = {
      connection: environment.nativeConnection,
      namespace: "default",
    };
    const workflowsPath = new URL("streambot.ts", import.meta.url).pathname;
    const workflow = await Worker.create({
      ...common,
      taskQueue: TASK_QUEUES.WORKFLOWS,
      workflowBundle: await workflowBundleFor(workflowsPath),
    });
    const activity = await Worker.create({
      ...common,
      taskQueue: TASK_QUEUES.STREAMBOT,
      activities,
    });
    const workflowId = crypto.randomUUID();
    const result: unknown = await workflow.runUntil(
      activity.runUntil(
        environment.client.workflow.execute(workflowType, {
          workflowId,
          taskQueue: TASK_QUEUES.WORKFLOWS,
        }),
      ),
    );
    const history = await environment.client.workflow
      .getHandle(workflowId)
      .fetchHistory();
    await Worker.runReplayHistory(
      { workflowBundle: await workflowBundleFor(workflowsPath) },
      history,
    );
    return result;
  } finally {
    await environment.teardown();
  }
}

test("LoL reconciliation uses its isolated Activity queue and replays its recorded history", async () => {
  let calls = 0;
  await runAndReplay("reconcileStreambotPlaybackWorkflow", {
    reconcileStreambotPlayback: () => {
      calls += 1;
    },
  });
  expect(calls).toBe(1);
}, 60_000);

test("sports listing refresh runs on the Streambot Activity queue, returns its summary, and replays", async () => {
  const summary = {
    refreshed: true as const,
    providers: {
      streameast: { ok: true as const, events: 14, durationMs: 1200 },
      tvsportslive: { ok: false as const, durationMs: 20_000 },
    },
  };
  let calls = 0;
  const result = await runAndReplay("refreshStreambotSportsListingsWorkflow", {
    refreshStreambotSportsListings: () => {
      calls += 1;
      return summary;
    },
  });
  expect(calls).toBe(1);
  expect(result).toEqual(summary);
}, 60_000);
