import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { expect, test } from "vitest";
import type { MediaNetworkActivities } from "@shepherdjerred/media/automation";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

const workflowsPath = new URL("core.ts", import.meta.url).pathname;

async function runNotificationWorkflow(
  activities: Pick<
    MediaNetworkActivities,
    "deliverMediaNotification" | "finishMediaOperation"
  >,
) {
  const workflowBundle = await workflowBundleFor(workflowsPath);
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  try {
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue: TASK_QUEUES.MEDIA_NETWORK,
      workflowBundle,
      activities,
    });
    return await worker.runUntil(async () => {
      const handle = await env.client.workflow.start(
        "deliverMediaNotificationWorkflow",
        {
          taskQueue: TASK_QUEUES.MEDIA_NETWORK,
          workflowId: `notif-test-${crypto.randomUUID()}`,
          args: [
            {
              operationId: "notif-op",
              notificationId: "notif-delivery",
            },
          ],
        },
      );
      const result = await handle.result();
      const history = await handle.fetchHistory();
      return { result, history, workflowId: handle.workflowId, workflowBundle };
    });
  } finally {
    await env.teardown();
  }
}

test("deliverMediaNotificationWorkflow retries delivery_rate_limited with backoff, completes on acceptance, and replays cleanly", async () => {
  let calls = 0;
  const finished: { status: string; reason: string | null }[] = [];
  const run = await runNotificationWorkflow({
    deliverMediaNotification: async () => {
      calls++;
      if (calls <= 2)
        return { status: "failed", reason: "delivery_rate_limited" };
      return { status: "accepted", reason: null };
    },
    finishMediaOperation: async (input) => {
      finished.push({ status: input.status, reason: input.reason });
    },
  });
  // 2 rate-limited attempts + 1 accepted attempt + 2 receipt observations.
  expect(calls).toBe(5);
  expect(finished).toEqual([{ status: "completed", reason: null }]);
  expect(run.result).toEqual({ status: "completed" });
  await expect(
    Worker.runReplayHistory(
      { workflowBundle: run.workflowBundle },
      run.history,
      run.workflowId,
    ),
  ).resolves.toBeUndefined();
}, 60_000);

test("deliverMediaNotificationWorkflow stops retrying once rate-limit budget is exhausted or permanent rejection occurs", async () => {
  let rateLimitedCalls = 0;
  const finishedExhausted: { status: string; reason: string | null }[] = [];
  const exhausted = await runNotificationWorkflow({
    deliverMediaNotification: async () => {
      rateLimitedCalls++;
      return { status: "failed", reason: "delivery_rate_limited" };
    },
    finishMediaOperation: async (input) => {
      finishedExhausted.push({ status: input.status, reason: input.reason });
    },
  });
  expect(rateLimitedCalls).toBe(5);
  expect(finishedExhausted).toEqual([
    { status: "reconciling", reason: "delivery_rate_limited" },
  ]);
  expect(exhausted.result).toEqual({
    status: "blocked",
    reason: "delivery_rate_limited",
  });

  let mixedCalls = 0;
  const mixedFinishes: string[] = [];
  const mixed = await runNotificationWorkflow({
    deliverMediaNotification: async () => {
      mixedCalls++;
      return mixedCalls === 1
        ? { status: "failed", reason: "delivery_rate_limited" }
        : { status: "failed", reason: "delivery_rejected" };
    },
    finishMediaOperation: async (input) => {
      mixedFinishes.push(input.status);
    },
  });
  expect(mixedCalls).toBe(2);
  expect(mixedFinishes).toEqual(["reconciling"]);
  expect(mixed.result).toEqual({
    status: "blocked",
    reason: "delivery_rejected",
  });

  // Normal accepted and rejected histories record no patch marker and replay cleanly.
  const acceptedFinishes: string[] = [];
  const accepted = await runNotificationWorkflow({
    deliverMediaNotification: async () => ({
      status: "accepted",
      reason: null,
    }),
    finishMediaOperation: async (input) => {
      acceptedFinishes.push(input.status);
    },
  });
  expect(acceptedFinishes).toEqual(["completed"]);
  expect(
    accepted.history.events?.some(
      (event) => event.markerRecordedEventAttributes != null,
    ),
  ).toBe(false);
  await expect(
    Worker.runReplayHistory(
      { workflowBundle: accepted.workflowBundle },
      accepted.history,
      accepted.workflowId,
    ),
  ).resolves.toBeUndefined();
}, 60_000);
