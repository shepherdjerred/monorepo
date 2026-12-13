import path from "node:path";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { Worker } from "@temporalio/worker";
import { historyToJSON } from "@temporalio/common/proto-utils";
import { expect, test } from "vitest";
import type { PlexPresentationReport } from "@shepherdjerred/media/plex-presentation";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { MEDIA_PRESENTATION_SCHEDULE } from "#schedules/plex-presentation/definition.ts";
import {
  mediaWorkflowWorkerScript,
  createMovieRoleEnvironment,
  pinnedMovieRuntimes,
  startMovieWorkflowWorker,
  closeMovieRoleFixture,
  movieWorkflowChildEnvironment,
} from "#activities/media/testing/role-worker.ts";
import { replayWorkflowFile } from "#activities/media/testing/process.ts";
import { assertPrivateHistory } from "#activities/media/testing/history.ts";
import { createPresentationWorkerActivities } from "./activities.ts";

const report: PlexPresentationReport = {
  mode: "compare",
  collections: [],
  posters: {
    unchanged: 0,
    wouldUpdate: 0,
    updated: 0,
    manual: 2,
    unavailable: 0,
    legacyOverlay: 12,
  },
};

test("the paused daily comparison and separate sync execute on Media Network and replay with aggregate history", async () => {
  expect(MEDIA_PRESENTATION_SCHEDULE.initialPauseNote).toContain("Kometa");
  expect(MEDIA_PRESENTATION_SCHEDULE.workflowType).toBe(
    "compareMediaPlexPresentationWorkflow",
  );
  const { temporal, node } = pinnedMovieRuntimes();
  const directory = await mkdtemp(path.join(tmpdir(), "media-presentation-"));
  const environment = await createMovieRoleEnvironment(temporal);
  const childEnvironment = movieWorkflowChildEnvironment();
  const script = mediaWorkflowWorkerScript;
  let workflow: Bun.Subprocess | undefined;
  const workers: Worker[] = [];
  const running: Promise<void>[] = [];
  const syncExecutions: string[] = [];
  try {
    workflow = await startMovieWorkflowWorker({
      node,
      script,
      address: environment.address,
      directory,
      childEnvironment,
    });
    const network = await Worker.create({
      connection: environment.nativeConnection,
      namespace: "dev",
      taskQueue: TASK_QUEUES.MEDIA_NETWORK,
      activities: createPresentationWorkerActivities(async () => ({
        plexPresentation: {
          compareMediaPlexPresentation: async (signal, progress) => {
            signal.throwIfAborted();
            progress();
            return report;
          },
          syncMediaPlexPresentation: async (signal, progress, execution) => {
            signal.throwIfAborted();
            progress();
            syncExecutions.push(execution.runId);
            return { ...report, mode: "apply" };
          },
        },
      })),
    });
    workers.push(network);
    running.push(network.run());
    for (const type of [
      MEDIA_PRESENTATION_SCHEDULE.workflowType,
      "syncMediaPlexPresentationWorkflow",
    ]) {
      const handle = await environment.client.workflow.start(type, {
        workflowId: "fixture-" + type,
        taskQueue: TASK_QUEUES.WORKFLOWS,
        args: [],
      });
      const compare = type === MEDIA_PRESENTATION_SCHEDULE.workflowType;
      await expect(handle.result()).resolves.toEqual({
        ...report,
        mode: compare ? "compare" : "apply",
      });
      expect(syncExecutions).toEqual(
        compare ? [] : [handle.firstExecutionRunId],
      );
      const history = historyToJSON(await handle.fetchHistory());
      assertPrivateHistory(history, [
        "X-Plex-Token",
        "originalHash",
        "ratingKey",
        "serverMachineId",
      ]);
      const filename = path.join(directory, type + ".json");
      await Bun.write(filename, history);
      await replayWorkflowFile({ node, script, filename, childEnvironment });
    }
  } finally {
    await closeMovieRoleFixture({
      workflow,
      fixture: undefined,
      environment,
      directory,
      workers,
      running,
    });
  }
}, 120_000);
