import { historyFromJSON } from "@temporalio/common/proto-utils";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { expect, test } from "vitest";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";
import beforeRefReapHistory from "./fixtures/ci-workspace-reaper-before-ref-reap.history.json" with { type: "json" };

test("runs CI workspace reap then orphan merge-train ref reap and replays deterministically", async () => {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  const workflowBundle = await workflowBundleFor(
    new URL("ci-workspace-reaper.ts", import.meta.url).pathname,
  );
  const calls: string[] = [];
  const workflows = await Worker.create({
    connection: env.nativeConnection,
    taskQueue: TASK_QUEUES.WORKFLOWS,
    workflowBundle,
  });
  const infraWorker = await Worker.create({
    connection: env.nativeConnection,
    taskQueue: TASK_QUEUES.INFRA,
    activities: {
      reapLeakedCiWorkspaces() {
        calls.push("infra:reapLeakedCiWorkspaces");
        return {
          deletedPods: ["wp-pod-1"],
          deletedClaims: ["wp-claim-1"],
          skipped: [],
          deferredPods: 0,
          deferredClaims: 0,
          mountedClaims: [],
        };
      },
    },
  });
  const mergeWorker = await Worker.create({
    connection: env.nativeConnection,
    taskQueue: TASK_QUEUES.MERGE,
    activities: {
      reapOrphanMergeTrainRefs() {
        calls.push("merge:reapOrphanMergeTrainRefs");
        return {
          deletedRefs: ["merge-train/MT-11-a1"],
          skippedRefs: [],
          keptActiveRefs: ["merge-train/MT-12-a1"],
          deferredRefs: 0,
        };
      },
    },
  });
  const runInfra = infraWorker.run();
  const runMerge = mergeWorker.run();
  try {
    const handle = await env.client.workflow.start(
      "runCiWorkspaceReaperWorkflow",
      {
        workflowId: crypto.randomUUID(),
        taskQueue: TASK_QUEUES.WORKFLOWS,
        args: [],
      },
    );
    await workflows.runUntil(handle.result());
    const history = await handle.fetchHistory();
    const patchMarker = history.events?.find(
      (event) =>
        event.markerRecordedEventAttributes?.markerName === "core_patch",
    );
    const patchPayload =
      patchMarker?.markerRecordedEventAttributes?.details?.["patch-data"]
        ?.payloads?.[0]?.data;
    expect(patchPayload).toBeDefined();
    expect(
      Buffer.from(patchPayload ?? new Uint8Array()).toString("utf8"),
    ).toContain("reap-orphan-merge-train-refs-v1");
    await Worker.runReplayHistory({ workflowBundle }, history);
  } finally {
    infraWorker.shutdown();
    mergeWorker.shutdown();
    await Promise.all([runInfra, runMerge]);
    await env.teardown();
  }
  expect(calls).toEqual([
    "infra:reapLeakedCiWorkspaces",
    "merge:reapOrphanMergeTrainRefs",
  ]);
}, 60_000);

test("replays pre-patch runCiWorkspaceReaperWorkflow history deterministically", async () => {
  const workflowBundle = await workflowBundleFor(
    new URL("ci-workspace-reaper.ts", import.meta.url).pathname,
  );
  const recorded = historyFromJSON(beforeRefReapHistory);
  expect(JSON.stringify(recorded)).not.toContain(
    "reap-orphan-merge-train-refs-v1",
  );
  await Worker.runReplayHistory({ workflowBundle }, recorded);
}, 60_000);
