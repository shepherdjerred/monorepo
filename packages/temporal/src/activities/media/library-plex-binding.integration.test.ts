import {
  createMovieRoleEnvironment,
  createMovieRoleTempDir,
  pinnedMovieRuntimes,
  startPinnedMovieWorkflowWorker,
  closeMovieRoleFixtureSequential,
  startWorkflowOnMediaQueue,
  stopOptionalWorker,
} from "./testing/role-worker.ts";
import { replayPrivateHistoryFile } from "./testing/replay.ts";
import { Worker } from "@temporalio/worker";
import { Context } from "@temporalio/activity";
import { expect, test } from "vitest";
import { createLibraryBindingWorkerFixture } from "@shepherdjerred/media/testing/library-binding";
import { createLibraryPlexBindingNetworkActivities } from "./plex-binding.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

/** Bun runs real Activities and files; the credentialless Node process owns Workflow isolates/replay. */
test("initial library outbox reaches the real Network Activity and retains replayable IDs-only history", async () => {
  const { temporal, node } = pinnedMovieRuntimes();
  const directory = await createMovieRoleTempDir("media-library-worker-");
  const environment = await createMovieRoleEnvironment(temporal);
  let fixture:
    | Awaited<ReturnType<typeof createLibraryBindingWorkerFixture>>
    | undefined;
  let workflow: Bun.Subprocess | undefined;
  let network: Worker | undefined;
  let running: Promise<void> | undefined;
  try {
    fixture = await createLibraryBindingWorkerFixture();
    const scenario = fixture;
    const startedWorker = await startPinnedMovieWorkflowWorker({
      node,
      address: environment.address,
      directory,
    });
    workflow = startedWorker.workflow;
    const { script, childEnvironment } = startedWorker;
    let invocations = 0;
    const activities = createLibraryPlexBindingNetworkActivities(() => {
      invocations++;
      expect(Context.current().info.startToCloseTimeoutMs).toBe(120_000);
      expect(Context.current().info.scheduleToCloseTimeoutMs).toBe(180_000);
      return Promise.resolve(scenario.runtime);
    });
    network = await Worker.create({
      connection: environment.nativeConnection,
      namespace: "dev",
      taskQueue: TASK_QUEUES.MEDIA_NETWORK,
      activities: {
        ...activities,
        finishMediaOperation: scenario.finishMediaOperation,
      },
    });
    running = network.run();
    const dispatched = await scenario.dispatch(async (start) => {
      if (start.input["operationId"] !== scenario.input.operationId)
        throw new Error("Unrelated fixture setup command remains deferred");
      expect(start.workflowType).toBe("verifyLibraryPlexBindingWorkflow");
      expect(start.input).toEqual(scenario.input);
      await startWorkflowOnMediaQueue(environment, start);
    });
    expect(dispatched.dispatched).toBe(1);
    const handle = environment.client.workflow.getHandle(
      `media-operation-${scenario.input.operationId}`,
    );
    expect(await handle.result()).toEqual({
      status: "verified",
      bindingCount: 1,
    });
    expect(invocations).toBe(1);
    const evidence = await scenario.evidence();
    expect(evidence.operation).toMatchObject({
      status: "completed",
      result: { libraryPlexReceiptV1: { receipt: { input: scenario.input } } },
    });
    expect(evidence.operation.outbox?.dispatchedAt).not.toBeNull();
    expect(evidence.bindings).toHaveLength(1);
    expect(evidence.attempts).toBe(0);
    expect(
      evidence.calls.filter((call) => call === "/library/sections/1/all"),
    ).toHaveLength(2);
    await replayPrivateHistoryFile(
      await handle.fetchHistory(),
      ["Synthetic Film", "libraryPlexReceiptV1"],
      { node, script, directory, childEnvironment },
    );
  } finally {
    await closeMovieRoleFixtureSequential({
      stopActivities: () => stopOptionalWorker(network, running),
      workflow,
      fixture: fixture,
      environment,
      directory,
    });
  }
}, 60_000);
