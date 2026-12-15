import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { expect, test } from "vitest";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  createWorkflowTestWorker,
  replayWorkflowHistory,
} from "#workflows/test-support.ts";
import { assertNativeProofScenario } from "./testing/native-proof.test-support.ts";

const workflowsPath = new URL("../index.ts", import.meta.url).pathname;
test.each(["protected", "lost-file-ack", "publication-drift"] as const)(
  "native quarantine restore %s never reports available without publication and replays",
  async (scenario) => {
    const environment = await TestWorkflowEnvironment.createTimeSkipping();
    let attempts = 0;
    let physicalMoves = 0;
    let published = 0;
    const finished: string[] = [];
    const worker = await createWorkflowTestWorker(environment, workflowsPath);
    const networkWorker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue: TASK_QUEUES.MEDIA_NETWORK,
      activities: {
        async publishRestoredMedia() {
          published++;
          return scenario === "publication-drift"
            ? { status: "blocked", reason: "intent_changed" }
            : { status: "available", reason: null };
        },
        async finishMediaOperation(input: { status: string }) {
          finished.push(input.status);
        },
      },
    });
    const fileWorker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue: TASK_QUEUES.MEDIA_FILES,
      activities: {
        async restoreNativeQuarantineFiles() {
          attempts++;
          if (scenario === "protected")
            return {
              status: "protected",
              reason:
                "native_quarantine_all_leaves_need_current_positive_intent",
            };
          if (physicalMoves === 0) physicalMoves++;
          if (scenario === "lost-file-ack" && attempts === 1)
            throw new Error(
              "Lost activity acknowledgment after committed physical restore",
            );
          return { status: "restored" };
        },
      },
    });
    const networkRun = networkWorker.run();
    const fileRun = fileWorker.run();
    try {
      const handle = await environment.client.workflow.start(
        "restoreNativeQuarantineWorkflow",
        {
          workflowId: crypto.randomUUID(),
          taskQueue: TASK_QUEUES.WORKFLOWS,
          args: [
            {
              operationId: "operation",
              continuationId: "continuation",
              mediaId: "media",
              generation: 2,
            },
          ],
        },
      );
      await worker.runUntil(handle.result());
      expect(finished).toEqual([
        scenario === "lost-file-ack" ? "completed" : "reconciling",
      ]);
      expect(physicalMoves).toBe(scenario === "protected" ? 0 : 1);
      expect(published).toBe(scenario === "protected" ? 0 : 1);
      if (scenario === "lost-file-ack") expect(attempts).toBe(2);
      await replayWorkflowHistory(workflowsPath, handle);
    } finally {
      networkWorker.shutdown();
      fileWorker.shutdown();
      await Promise.all([networkRun, fileRun]);
      await environment.teardown();
    }
  },
  60_000,
);
test.each(["long-hash", "failure", "cancel", "lost-ack"] as const)(
  "native quarantine %s preserves durable proof authority and replays",
  async (scenario) => {
    await assertNativeProofScenario({
      scenario,
      workflowsPath,
      workflowName: "applyNativeQuarantineWorkflow",
      observeActivityName: "observeNativeQuarantine",
      applyActivityName: "applyNativeQuarantineFiles",
    });
  },
  60_000,
);
