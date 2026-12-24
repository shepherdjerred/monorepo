import { randomUUID } from "node:crypto";
import { ApplicationFailure } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { EtcdSnapshotActivities } from "#activities/infra/etcd-snapshot/activity.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { runWorkflowWithActivityWorker } from "#workflows/test-support.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";
import { runEtcdSnapshotWorkflow } from "./etcd-snapshot.ts";

const WORKFLOW_BUNDLE_PATH = new URL("../index.ts", import.meta.url).pathname;

const RECEIPT = {
  key: "torvalds/2026-12-24T064005Z-r4242.db.zst.age",
  capturedAt: "2026-12-24T06:40:05.000Z",
  bytes: 523_063_328,
  revision: 4242,
  keys: 17,
  storedBytes: 90_000_000,
};

let environment: TestWorkflowEnvironment;

beforeAll(async () => {
  environment = await TestWorkflowEnvironment.createTimeSkipping();
}, 60_000);

afterAll(async () => {
  await environment.teardown();
});

function execute(workflowId: string, activities: EtcdSnapshotActivities) {
  return runWorkflowWithActivityWorker(environment, {
    activityTaskQueue: TASK_QUEUES.ETCD_BACKUP,
    workflowPath: WORKFLOW_BUNDLE_PATH,
    activities,
    execute: () =>
      environment.client.workflow.execute(runEtcdSnapshotWorkflow, {
        workflowId,
        taskQueue: TASK_QUEUES.WORKFLOWS,
      }),
  });
}

test("stores a snapshot before it expires old ones, and replays", async () => {
  const calls: string[] = [];
  const workflowId = `etcd-snapshot-${randomUUID()}`;
  const result = await execute(workflowId, {
    captureEtcdSnapshot: async () => {
      calls.push("capture");
      return RECEIPT;
    },
    pruneEtcdSnapshots: async () => {
      calls.push("prune");
      return ["torvalds/old"];
    },
  });

  expect(calls).toEqual(["capture", "prune"]);
  expect(result).toEqual({ ...RECEIPT, expired: ["torvalds/old"] });

  const history = await environment.client.workflow
    .getHandle(workflowId)
    .fetchHistory();
  await Worker.runReplayHistory(
    { workflowBundle: await workflowBundleFor(WORKFLOW_BUNDLE_PATH) },
    history,
  );
}, 120_000);

test("deletes nothing when no snapshot was stored", async () => {
  let pruned = false;
  await expect(
    execute(`etcd-snapshot-${randomUUID()}`, {
      captureEtcdSnapshot: () =>
        Promise.reject(ApplicationFailure.nonRetryable("no snapshot")),
      pruneEtcdSnapshots: async () => {
        pruned = true;
        return [];
      },
    }),
  ).rejects.toThrow();
  expect(pruned).toBe(false);
}, 120_000);
