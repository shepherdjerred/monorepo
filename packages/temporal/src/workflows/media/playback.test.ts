import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { WorkflowFailedError } from "@temporalio/client";
import { expect, test } from "vitest";
import type { PlaybackActivities } from "@shepherdjerred/media/playback";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

const workflowsPath = new URL("../index.ts", import.meta.url).pathname;

async function runPlaybackWorkflow(
  activities: PlaybackActivities,
  options: { expectFailure?: boolean } = {},
) {
  const environment = await TestWorkflowEnvironment.createTimeSkipping();
  const workflowBundle = await workflowBundleFor(workflowsPath);
  const workflowWorker = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue: TASK_QUEUES.WORKFLOWS,
    workflowBundle,
  });
  const networkWorker = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue: TASK_QUEUES.MEDIA_NETWORK,
    activities,
  });
  const networkRun = networkWorker.run();
  try {
    const handle = await environment.client.workflow.start(
      "reconcileMediaPlaybackWorkflow",
      {
        workflowId: crypto.randomUUID(),
        taskQueue: TASK_QUEUES.WORKFLOWS,
      },
    );
    const result = await workflowWorker.runUntil(async () => {
      try {
        return await handle.result();
      } catch (error) {
        if (
          options.expectFailure === true &&
          error instanceof WorkflowFailedError
        )
          return { failed: true };
        throw error;
      }
    });
    await Worker.runReplayHistory(
      { workflowBundle },
      await handle.fetchHistory(),
    );
    return result;
  } finally {
    networkWorker.shutdown();
    await networkRun;
    await environment.teardown();
  }
}

test("reconcileMediaPlaybackWorkflow retries reconcileMediaRequestInterests up to 4 attempts and replays cleanly", async () => {
  let interestAttempts = 0;
  const result = await runPlaybackWorkflow({
    reconcileMediaPlayback: async () => ({
      observed: 3,
      completed: 1,
      rejections: [],
    }),
    reconcileMediaRequestInterests: async () => {
      interestAttempts++;
      if (interestAttempts < 4)
        throw new Error("Simulated P2010 serialization conflict");
      return { processed: 2, nextCursor: null };
    },
  });
  expect(interestAttempts).toBe(4);
  expect(result).toEqual({
    observed: 3,
    completed: 1,
    rejections: [],
    processed: 2,
  });
}, 60_000);

test("reconcileMediaPlaybackWorkflow fails after exhausting all 4 interest reconciliation attempts", async () => {
  let interestAttempts = 0;
  const result = await runPlaybackWorkflow(
    {
      reconcileMediaPlayback: async () => ({
        observed: 0,
        completed: 0,
        rejections: [],
      }),
      reconcileMediaRequestInterests: async () => {
        interestAttempts++;
        throw new Error("Persistent serialization conflict");
      },
    },
    { expectFailure: true },
  );
  expect(interestAttempts).toBe(4);
  expect(result).toEqual({ failed: true });
}, 60_000);
