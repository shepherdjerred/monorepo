import { createAcquisitionRoleTestWorkers } from "#activities/media/testing/activity-workers.ts";
import path from "node:path";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { Worker } from "@temporalio/worker";

import { expect, test } from "vitest";
import { createMultiSeasonRoleFixtureV1 } from "@shepherdjerred/media/testing/multi-season-workflow";
import { createSeriesPackFeedWorkerActivities } from "#activities/media/series-pack-feed.ts";

import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  createMovieRoleEnvironment,
  closeMovieRoleFixture,
  pinnedMovieRuntimes,
  startPinnedMovieWorkflowWorker,
} from "#activities/media/testing/role-worker.ts";
import { replaySeriesPackRoleHistories } from "./replay.ts";
import {
  assertInitialSeriesPackEvidence,
  assertSeriesPackBindingsUpdated,
} from "./rollback-role-assertions.ts";

test("actual multi-season feed outbox reaches separate Node, Network and Files workers, prepares publication and serves both Plex seasons without personal consent fabrication", async () => {
  const { temporal, node } = pinnedMovieRuntimes();
  const directory = await mkdtemp(
    path.join(tmpdir(), "media-series-pack-role-"),
  );
  const environment = await createMovieRoleEnvironment(temporal);
  let fixture:
    | Awaited<ReturnType<typeof createMultiSeasonRoleFixtureV1>>
    | undefined;
  let workflow: Bun.Subprocess | undefined;
  const workers: Worker[] = [];
  const running: Promise<void>[] = [];
  try {
    fixture = await createMultiSeasonRoleFixtureV1();
    const scenario = fixture;
    const before = await scenario.evidence();
    assertInitialSeriesPackEvidence(before);
    const startedWorker = await startPinnedMovieWorkflowWorker({
      node,
      address: environment.address,
      directory,
    });
    workflow = startedWorker.workflow;
    const { script, childEnvironment } = startedWorker;
    const { network, files } = await createAcquisitionRoleTestWorkers(
      environment,
      scenario,
      createSeriesPackFeedWorkerActivities(() =>
        Promise.resolve({ seriesPackFeed: scenario.seriesPackFeed }),
      ),
    );
    workers.push(network, files);
    running.push(network.run(), files.run());
    const started: { workflowId: string; phase: "feed" | "acquire" }[] = [];
    const dispatch = () =>
      scenario.dispatch(async (start) => {
        const phase = await scenario.roleCommand(start);
        if (phase === null)
          throw new Error(
            "Unrelated adoption and independent commands stay queued",
          );
        expect(start.workflowType).toBe(
          phase === "feed"
            ? "matchSeriesPackFeedSourceWorkflow"
            : "reconcileMediaWorkflow",
        );
        await environment.client.workflow.start(start.workflowType, {
          workflowId: start.workflowId,
          taskQueue: TASK_QUEUES.WORKFLOWS,
          args: [start.input],
        });
        started.push({ workflowId: start.workflowId, phase });
      });
    for (
      let page = 0;
      page < 8 && !started.some((start) => start.phase === "feed");
      page++
    )
      await dispatch();
    const feed = started.find((start) => start.phase === "feed");
    if (feed === undefined)
      throw new Error("Actual pack feed outbox was not dispatched");
    await environment.client.connection.withDeadline(Date.now() + 20_000, () =>
      environment.client.workflow.getHandle(feed.workflowId).result(),
    );
    for (
      let page = 0;
      page < 8 && !started.some((start) => start.phase === "acquire");
      page++
    )
      await dispatch();
    const acquisition = started.find((start) => start.phase === "acquire");
    if (acquisition === undefined)
      throw new Error("Actual feed did not queue its selected acquisition");
    expect(
      await environment.client.connection.withDeadline(
        Date.now() + 20_000,
        () =>
          environment.client.workflow
            .getHandle(acquisition.workflowId)
            .result(),
      ),
    ).toEqual({ status: "completed" });
    const after = await scenario.evidence();
    expect(after.attempts).toHaveLength(1);
    const attempt = after.attempts[0];
    if (attempt === undefined)
      throw new Error("Actual new pack attempt missing");
    expect(attempt).toMatchObject({
      state: "completed",
      sponsorRequestId: null,
      reservations: [],
      torrent: { owned: true },
      identityEvidence: {
        schemaVersion: 4,
        source: { seriesPackV1: { schemaVersion: 1 } },
        management: { schemaVersion: 3, policyScope: "episodes" },
      },
    });
    expect([...attempt.mediaIds].sort()).toEqual([...scenario.mediaIds].sort());
    assertSeriesPackBindingsUpdated(after, before, 4, 2);
    expect(after.source).toEqual(before.source);
    const prepared = await replaySeriesPackRoleHistories({
      environment,
      node,
      script,
      directory,
      childEnvironment,
      executions: [
        ...started,
        { workflowId: `media-acquire-${attempt.id}`, phase: "acquire" },
      ],
    });
    expect(prepared).toBe(true);
  } finally {
    await closeMovieRoleFixture({
      workers,
      running,
      workflow,
      fixture,
      environment,
      directory,
    });
  }
}, 60_000);
