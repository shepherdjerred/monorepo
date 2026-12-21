import { historyFromJSON } from "@temporalio/common/proto-utils";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { expect, test } from "vitest";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";
import type { MergeResult } from "@shepherdjerred/ops-model/merge.ts";
import type { MergeTrainResult } from "@shepherdjerred/ops-model/merge-train.ts";
import beforeTrainPriorityHistory from "./fixtures/merge-tick-before-train-priority.history.json" with { type: "json" };

async function runTickWithActivities(
  activitiesImpl: Record<string, (...args: never[]) => unknown>,
): Promise<unknown> {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  const workflowBundle = await workflowBundleFor(
    new URL("merge.ts", import.meta.url).pathname,
  );
  const workflows = await Worker.create({
    connection: env.nativeConnection,
    taskQueue: TASK_QUEUES.WORKFLOWS,
    workflowBundle,
  });
  const activities = await Worker.create({
    connection: env.nativeConnection,
    taskQueue: TASK_QUEUES.MERGE,
    activities: activitiesImpl,
  });
  const run = activities.run();
  try {
    const handle = await env.client.workflow.start("runMergeTick", {
      workflowId: crypto.randomUUID(),
      taskQueue: TASK_QUEUES.WORKFLOWS,
      args: [],
    });
    const output = await workflows.runUntil(handle.result());
    await Worker.runReplayHistory(
      { workflowBundle },
      await handle.fetchHistory(),
    );
    return output;
  } finally {
    activities.shutdown();
    await run;
    await env.teardown();
  }
}

test("drains ready operations, retries only the durable result, and replays", async () => {
  const claims: string[] = [];
  const receipts: string[] = [];
  const output = await runTickWithActivities({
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
  });
  expect(output).toEqual({ processed: 2 });
  expect(new Set(claims).size).toBe(3);
  expect(receipts).toHaveLength(3);
  expect(receipts[0]).toBe(receipts[1]);
  expect(new Set([...claims, ...receipts]).size).toBe(5);
}, 60_000);

test("prioritizes Merge Train work ahead of continuous pending batch polling (INC-216)", async () => {
  const order: string[] = [];
  let trainCalls = 0;
  let batchCalls = 0;
  const output = await runTickWithActivities({
    claimAndRunMerge(_claim: string, requestId: string): MergeResult {
      batchCalls += 1;
      order.push(`batch:${String(batchCalls)}`);
      if (batchCalls === 1) {
        return {
          id: "MB-53",
          attempt: 1,
          revision: 1,
          requestId,
          outcome: {
            kind: "needs-train",
            baseSha: "a".repeat(40),
            reason: "Ready for Merge Train",
          },
        };
      }
      return {
        id: `MB-${String(40 + batchCalls)}`,
        attempt: 1,
        revision: 1,
        requestId,
        outcome: { kind: "pending", reason: "CI still running" },
      };
    },
    recordMergeResult(result: MergeResult) {
      return { id: result.id, state: "queued" };
    },
    claimAndRunMergeTrain(
      _claim: string,
      requestId: string,
    ): MergeTrainResult | null {
      trainCalls += 1;
      order.push(`train:${String(trainCalls)}`);
      if (trainCalls === 1 || trainCalls === 3) {
        return {
          id: trainCalls === 1 ? "MT-1" : "MT-2",
          attempt: 1,
          revision: 1,
          requestId,
          outcome: { kind: "pending", reason: "Train verifying" },
        };
      }
      return null;
    },
    recordMergeTrainResult(result: MergeTrainResult) {
      return { id: result.id, state: "verifying" };
    },
  });
  expect(output).toEqual({ processed: 12 });
  expect(order.slice(0, 6)).toEqual([
    "train:1",
    "train:2",
    "batch:1",
    "train:3",
    "train:4",
    "batch:2",
  ]);
  expect(trainCalls).toBe(4);
  expect(batchCalls).toBe(10);
}, 60_000);

test("replays pre-patch runMergeTick history deterministically", async () => {
  const workflowBundle = await workflowBundleFor(
    new URL("merge.ts", import.meta.url).pathname,
  );
  const recorded = historyFromJSON(beforeTrainPriorityHistory);
  expect(JSON.stringify(recorded)).not.toContain(
    "merge-tick-prioritize-trains-v1",
  );
  await Worker.runReplayHistory({ workflowBundle }, recorded);
}, 60_000);
