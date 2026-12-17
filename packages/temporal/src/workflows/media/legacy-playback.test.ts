import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { Context } from "@temporalio/activity";
import { expect, test } from "vitest";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

test("due sweep advances over protected assets on Files and replays the receipts", async () => {
  const environment = await TestWorkflowEnvironment.createTimeSkipping();
  const connection = environment.nativeConnection;
  const workflowBundle = await workflowBundleFor(
    new URL("../index.ts", import.meta.url).pathname,
  );
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  const cursors: (string | null)[] = [];
  const network = await Worker.create({
    connection,
    taskQueue: TASK_QUEUES.MEDIA_NETWORK,
    activities: {
      sweepMediaWork: ({ cursor }: { cursor: string | null }) =>
        Promise.resolve({
          processed: 1,
          nextCursor: cursor === null ? "page-two" : null,
        }),
    },
  });
  const files = await Worker.create({
    connection,
    taskQueue: TASK_QUEUES.MEDIA_FILES,
    activities: {
      measureLegacyPlaybackV1: ({
        afterAssetId,
      }: {
        afterAssetId: string | null;
      }) => {
        expect(Context.current().info.heartbeatTimeoutMs).toBe(60_000);
        cursors.push(afterAssetId);
        if (afterAssetId === null)
          return Promise.resolve({ status: "protected", nextAssetId: first });
        if (afterAssetId === first)
          return Promise.resolve({ status: "measured", nextAssetId: second });
        return Promise.resolve({ status: "empty", nextAssetId: null });
      },
    },
  });
  const workflow = await Worker.create({
    connection,
    taskQueue: TASK_QUEUES.WORKFLOWS,
    workflowBundle,
  });
  const workers = [network.run(), files.run()];
  try {
    const handle = await environment.client.workflow.start(
      "sweepMediaWorkflow",
      {
        workflowId: crypto.randomUUID(),
        taskQueue: TASK_QUEUES.WORKFLOWS,
        args: [{ kind: "due" }],
      },
    );
    expect(await workflow.runUntil(handle.result())).toEqual({ processed: 2 });
    expect(cursors).toEqual([null, first, second]);
    await Worker.runReplayHistory(
      { workflowBundle },
      await handle.fetchHistory(),
    );
  } finally {
    network.shutdown();
    files.shutdown();
    await Promise.all(workers);
    await environment.teardown();
  }
}, 60_000);
