import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { expect, test } from "vitest";
import type { LegacyHandoverInput } from "@shepherdjerred/media/legacy-handover";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

const workflowsPath = new URL("../index.ts", import.meta.url).pathname;
const report = { titles: [], exclusions: { added: 1, removed: 0 } };

test.each([
  { errors: [], failed: false },
  { errors: [{ id: "sonarr", message: "unavailable" }], failed: true },
])(
  "the handover passes on the chosen titles and fails loudly: $failed",
  async ({ errors, failed }) => {
    const environment = await TestWorkflowEnvironment.createTimeSkipping();
    const inputs: LegacyHandoverInput[] = [];
    const workflow = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue: TASK_QUEUES.WORKFLOWS,
      workflowBundle: await workflowBundleFor(workflowsPath),
    });
    const network = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue: TASK_QUEUES.MEDIA_NETWORK,
      activities: {
        handOverLegacyTitles: (input: LegacyHandoverInput) => {
          inputs.push(input);
          return Promise.resolve({ ...report, errors });
        },
      },
    });
    const running = network.run();
    try {
      const handle = await environment.client.workflow.start(
        "handOverLegacyTitlesWorkflow",
        {
          args: [{ titles: ["sonarr:75"] }],
          workflowId: crypto.randomUUID(),
          taskQueue: TASK_QUEUES.WORKFLOWS,
        },
      );
      const result = workflow.runUntil(handle.result());
      await (failed
        ? expect(result).rejects.toThrow()
        : expect(result).resolves.toEqual({ ...report, errors: [] }));
      expect(inputs).toEqual([{ titles: ["sonarr:75"] }]);
    } finally {
      network.shutdown();
      await running;
      await environment.teardown();
    }
  },
  60_000,
);
