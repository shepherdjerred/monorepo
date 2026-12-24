import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { expect, test } from "vitest";
import type { LibraryListing } from "@shepherdjerred/media/library-scan";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

const workflowsPath = new URL("../index.ts", import.meta.url).pathname;
const file = {
  kind: "movie",
  relativePath: "Fixture/Fixture.mkv",
  absolutePath: "/data/movies/Fixture/Fixture.mkv",
  facts: { sizeBytes: "10", mtimeMs: 1 },
};
const summary = {
  scannedFiles: 1,
  adoptedMovies: 1,
  adoptedEpisodes: 0,
  updatedAssets: 0,
  removedFiles: 2,
  skippedFiles: [{ relativePath: "odd.mkv", reason: "missing_tmdb_id" }],
};

test.each([
  { errors: [], failed: false },
  { errors: [{ relativePath: "/data/tv", message: "empty" }], failed: true },
])(
  "a scheduled library scan passes on the whole listing and fails loudly: $failed",
  async ({ errors, failed }) => {
    const environment = await TestWorkflowEnvironment.createTimeSkipping();
    const listings: LibraryListing[] = [];
    const workflow = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue: TASK_QUEUES.WORKFLOWS,
      workflowBundle: await workflowBundleFor(workflowsPath),
    });
    const files = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue: TASK_QUEUES.MEDIA_FILES,
      activities: {
        collectMediaLibraryDiskFiles: () => Promise.resolve([file]),
      },
    });
    const network = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue: TASK_QUEUES.MEDIA_NETWORK,
      activities: {
        reconcileMediaLibraryListing: (listing: LibraryListing) => {
          listings.push(listing);
          return Promise.resolve({ ...summary, errors });
        },
      },
    });
    const running = [files.run(), network.run()];
    try {
      const handle = await environment.client.workflow.start(
        "scanMediaLibraryWorkflow",
        { workflowId: crypto.randomUUID(), taskQueue: TASK_QUEUES.WORKFLOWS },
      );
      const result = workflow.runUntil(handle.result());
      await (failed
        ? expect(result).rejects.toThrow()
        : expect(result).resolves.toEqual({
            ...summary,
            skippedFiles: 1,
            errors: 0,
          }));
      expect(listings).toEqual([
        { files: [file], startedAt: expect.any(String) },
      ]);
    } finally {
      files.shutdown();
      network.shutdown();
      await Promise.all(running);
      await environment.teardown();
    }
  },
  60_000,
);
