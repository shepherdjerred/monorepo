import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { expect, test } from "vitest";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";
import type { MergeResult } from "@shepherdjerred/ops-model/merge.ts";

test("drains ready operations, retries only the durable result, and replays", async () => {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  const workflowBundle = await workflowBundleFor(
    new URL("merge.ts", import.meta.url).pathname,
  );
  const workflows = await Worker.create({
    connection: env.nativeConnection,
    taskQueue: TASK_QUEUES.WORKFLOWS,
    workflowBundle,
  });
  const claims: string[] = [];
  const receipts: string[] = [];
  const activities = await Worker.create({
    connection: env.nativeConnection,
    taskQueue: TASK_QUEUES.MERGE,
    activities: {
      claimAndRunMerge(claim: string, requestId: string) {
        claims.push(claim);
        if (claims.length === 3) return null;
        return {
          id: "MB-1",
          attempt: 1,
          revision: claims.length,
          requestId,
          outcome: { kind: "submitted", githubRequestId: "receipt" },
        };
      },
      recordMergeResult(result: MergeResult) {
        receipts.push(result.requestId);
        if (receipts.length === 1) throw new Error("Lost acknowledgement");
        return { id: result.id, state: "reconciling" };
      },
      claimAndRunMergeTrain() {
        return null;
      },
      recordMergeTrainResult() {
        return { id: "MT-1", state: "verifying" };
      },
    },
  });
  const run = activities.run();
  try {
    const handle = await env.client.workflow.start("runMergeTick", {
      workflowId: crypto.randomUUID(),
      taskQueue: TASK_QUEUES.WORKFLOWS,
      args: [],
    });
    expect(await workflows.runUntil(handle.result())).toEqual({ processed: 2 });
    expect(new Set(claims).size).toBe(3);
    expect(receipts).toHaveLength(3);
    expect(receipts[0]).toBe(receipts[1]);
    expect(new Set([...claims, ...receipts]).size).toBe(5);
    await Worker.runReplayHistory(
      { workflowBundle },
      await handle.fetchHistory(),
    );
  } finally {
    activities.shutdown();
    await run;
    await env.teardown();
  }
}, 60_000);
