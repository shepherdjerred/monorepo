import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { expect, test } from "vitest";
import type { LinkFailure } from "@shepherdjerred/media/link-check";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

const workflowsPath = new URL("../index.ts", import.meta.url).pathname;

test.each<{ network: LinkFailure[]; files: LinkFailure[] }>([
  { network: [], files: [] },
  {
    network: [{ link: "Plex", message: "unavailable" }],
    files: [{ link: "TV library", message: "read-only" }],
  },
])(
  "the daily check names every broken link: $network $files",
  async (failures) => {
    const environment = await TestWorkflowEnvironment.createTimeSkipping();
    const connection = environment.nativeConnection;
    const workflow = await Worker.create({
      connection,
      taskQueue: TASK_QUEUES.WORKFLOWS,
      workflowBundle: await workflowBundleFor(workflowsPath),
    });
    const activities = await Promise.all([
      Worker.create({
        connection,
        taskQueue: TASK_QUEUES.MEDIA_NETWORK,
        activities: {
          checkMediaNetworkLinks: () => Promise.resolve(failures.network),
        },
      }),
      Worker.create({
        connection,
        taskQueue: TASK_QUEUES.MEDIA_FILES,
        activities: {
          checkMediaLibraryWritable: () => Promise.resolve(failures.files),
        },
      }),
    ]);
    const running = activities.map((worker) => worker.run());
    try {
      const handle = await environment.client.workflow.start(
        "checkMediaLinksWorkflow",
        { workflowId: crypto.randomUUID(), taskQueue: TASK_QUEUES.WORKFLOWS },
      );
      const result = workflow.runUntil(handle.result());
      await (failures.network.length === 0
        ? expect(result).resolves.toEqual({ ok: true })
        : expect(result).rejects.toMatchObject({
            cause: {
              message:
                "Media links are broken: Plex (unavailable); TV library (read-only)",
            },
          }));
    } finally {
      for (const worker of activities) worker.shutdown();
      await Promise.all(running);
      await environment.teardown();
    }
  },
  60_000,
);
