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
import { createProviderFeedWorkerFixture } from "@shepherdjerred/media/testing/provider-feed";
import { TASK_QUEUES } from "#shared/task-queues.ts";

test("native source outbox executes matching on the real Network worker and replays an IDs-only history", async () => {
  const { temporal, node } = pinnedMovieRuntimes();
  const directory = await createMovieRoleTempDir("media-feed-worker-");
  const environment = await createMovieRoleEnvironment(temporal);
  let fixture:
    | Awaited<ReturnType<typeof createProviderFeedWorkerFixture>>
    | undefined;
  let workflow: Bun.Subprocess | undefined;
  let network: Worker | undefined;
  let running: Promise<void> | undefined;
  try {
    fixture = await createProviderFeedWorkerFixture();
    const scenario = fixture;
    const startedWorker = await startPinnedMovieWorkflowWorker({
      node,
      address: environment.address,
      directory,
    });
    workflow = startedWorker.workflow;
    const { script, childEnvironment } = startedWorker;
    network = await Worker.create({
      connection: environment.nativeConnection,
      namespace: "dev",
      taskQueue: TASK_QUEUES.MEDIA_NETWORK,
      activities: {
        matchProviderFeedSource: (input: typeof scenario.input) => {
          expect(Context.current().info.startToCloseTimeoutMs).toBe(120_000);
          expect(Context.current().info.scheduleToCloseTimeoutMs).toBe(180_000);
          return scenario.matchProviderFeedSource(input);
        },
        finishMediaOperation: scenario.finishMediaOperation,
      },
    });
    running = network.run();
    const dispatched = await scenario.dispatch(async (start) => {
      if (start.input["operationId"] !== scenario.input.operationId)
        throw new Error("Unrelated fixture setup remains deferred");
      expect(start.workflowType).toBe("matchProviderFeedSourceWorkflow");
      await startWorkflowOnMediaQueue(environment, start);
    });
    expect(dispatched.dispatched).toBe(1);
    const handle = environment.client.workflow.getHandle(
      `media-operation-${scenario.input.operationId}`,
    );
    await handle.result();
    const evidence = await scenario.evidence();
    expect(evidence.operation).toMatchObject({
      status: "completed",
      result: {
        feedMatchV1: { sourceId: scenario.input.sourceId, completed: true },
      },
    });
    expect(evidence.operation.outbox?.dispatchedAt).not.toBeNull();
    expect(evidence.queued).toHaveLength(1);
    expect(evidence.queued[0]?.outbox).toMatchObject({
      kind: "reconcile_media",
      dispatchedAt: null,
    });
    expect(evidence.attempts).toBe(0);
    expect(evidence.torrents).toBe(0);
    await replayPrivateHistoryFile(
      await handle.fetchHistory(),
      ["Feed.Fixture", "magnet:", "encryptedSource", "sourceHash"],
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
