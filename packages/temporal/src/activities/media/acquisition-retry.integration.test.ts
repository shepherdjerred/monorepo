import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { Context } from "@temporalio/activity";
import { expect, test } from "vitest";
import type { createMediaFileRuntime } from "@shepherdjerred/media/automation/network";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { createMediaWorkflowTestWorker } from "./testing/workflow-workers.ts";
import { createAcquisitionFileWorkerActivities } from "./acquisition.ts";

type AcquisitionFileFacet = Awaited<
  ReturnType<typeof createMediaFileRuntime>
>["acquisition"];
type FileExecution = Parameters<AcquisitionFileFacet["promoteMediaFiles"]>[1];
type InvocationObservation = {
  execution: FileExecution;
  attempt: number;
};
type FinishPayload = {
  operationId: string;
  status: string;
  reason: string | null;
};

const input = {
  operationId: "00000000-0000-4000-8000-000000000001",
  attemptId: "00000000-0000-4000-8000-000000000002",
};
const unexpected = () => Promise.reject(new Error("Unexpected Files activity"));
const workflowsPath = new URL("../../workflows/media/core.ts", import.meta.url)
  .pathname;

async function runAcquisitionScenario(options: {
  inspectAndStageMedia: AcquisitionFileFacet["inspectAndStageMedia"];
  promoteMediaFiles: AcquisitionFileFacet["promoteMediaFiles"];
  onFinish?: (payload: FinishPayload) => void;
  verify: (handle: {
    result: () => Promise<unknown>;
    fetchHistory: () => Promise<Parameters<typeof Worker.runReplayHistory>[1]>;
  }) => Promise<void>;
}) {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  const files = await Worker.create({
    connection: env.nativeConnection,
    taskQueue: TASK_QUEUES.MEDIA_FILES,
    activities: createAcquisitionFileWorkerActivities(() =>
      Promise.resolve({
        acquisition: {
          cleanupSupersededMediaFile: unexpected,
          exposeMediaUpgradeV1: unexpected,
          abortMediaUpgradeV1: unexpected,
          retireMediaUpgradeAliasV1: unexpected,
          prepareSeriesPackPublication: unexpected,
          stageSeriesPackMembersV1: unexpected,
          sealSeriesPackStagingV1: unexpected,
          prepareSeriesPackMembersPublicationV1: unexpected,
          sealSeriesPackPublicationIntentV1: unexpected,
          publishSeriesPackMembersV1: unexpected,
          sealSeriesPackPublicationOutcomeV1: unexpected,
          compensateSeriesPackMembersV1: unexpected,
          sealSeriesPackCompensationV1: unexpected,
          rollbackPublishedSeriesPackV1: unexpected,
          inspectAndStageMedia: options.inspectAndStageMedia,
          promoteMediaFiles: options.promoteMediaFiles,
        },
      }),
    ),
  });
  const network = await Worker.create({
    connection: env.nativeConnection,
    taskQueue: TASK_QUEUES.MEDIA_NETWORK,
    activities: {
      publishRolledBackMedia: () =>
        Promise.resolve({ status: "not_applicable", reason: null }),
      observeMediaAcquisition: () =>
        Promise.resolve({ status: "ready", reason: null }),
      publishMediaToPlex: () =>
        Promise.resolve({ status: "available", reason: null }),
      finalizeMediaAcquisition: () => Promise.resolve(),
      finishMediaOperation: (payload: FinishPayload) => {
        options.onFinish?.(payload);
        return Promise.resolve();
      },
    },
  });
  const workflows = await createMediaWorkflowTestWorker(env, workflowsPath);
  const running = [files.run(), network.run()];
  try {
    const handle = await env.client.workflow.start(
      "acquireMediaReleaseWorkflow",
      {
        workflowId: crypto.randomUUID(),
        taskQueue: TASK_QUEUES.WORKFLOWS,
        args: [{ ...input, submitted: true }],
      },
    );
    await workflows.runUntil(() => options.verify(handle));
    const history = await handle.fetchHistory();
    await Worker.runReplayHistory({ workflowsPath }, history);
    return history;
  } finally {
    files.shutdown();
    network.shutdown();
    await Promise.all(running);
    await env.teardown();
  }
}

test.each([false, true])(
  "native acquisition retries local expiry with a new original invocation and the unchanged three-attempt cap (exhausted=%s)",
  async (exhausted) => {
    const observations: InvocationObservation[] = [];
    const history = await runAcquisitionScenario({
      promoteMediaFiles: () =>
        Promise.resolve({ status: "published" as const }),
      inspectAndStageMedia: (_input: unknown, execution: FileExecution) => {
        expect(execution.signal.aborted).toBe(false);
        observations.push({
          execution,
          attempt: Context.current().info.attempt,
        });
        return Promise.resolve(
          exhausted || observations.length === 1
            ? {
                status: "blocked" as const,
                reason: "publication_authority_expired",
              }
            : { status: "staged" as const },
        );
      },
      verify: async (handle) => {
        await (exhausted
          ? expect(handle.result()).rejects.toMatchObject({
              cause: { cause: { type: "CompensationActivityFailure" } },
            })
          : expect(handle.result()).resolves.toEqual({
              status: "completed",
            }));
      },
    });
    expect(observations).toHaveLength(exhausted ? 3 : 2);
    expect(observations.map((observation) => observation.attempt)).toEqual(
      exhausted ? [1, 2, 3] : [1, 2],
    );
    const executions = observations.map((observation) => observation.execution);
    expect(new Set(executions).size).toBe(observations.length);
    expect(new Set(executions.map((execution) => execution.signal)).size).toBe(
      observations.length,
    );
    const scheduled = history.events?.find(
      (event) =>
        event.activityTaskScheduledEventAttributes?.activityType?.name ===
        "inspectAndStageMedia",
    )?.activityTaskScheduledEventAttributes;
    expect(scheduled?.retryPolicy?.maximumAttempts).toBe(3);
    expect(Number(scheduled?.startToCloseTimeout?.seconds?.toString())).toBe(
      43_200,
    );
    expect(Number(scheduled?.heartbeatTimeout?.seconds?.toString())).toBe(60);
  },
  60_000,
);

test("corrupt filePlan fails non-retryably on attempt 1 and transitions acquisition cleanly to terminal blocked (needs_owner_review)", async () => {
  const promoteAttempts: number[] = [];
  const finishCalls: FinishPayload[] = [];
  await runAcquisitionScenario({
    inspectAndStageMedia: () => Promise.resolve({ status: "staged" as const }),
    promoteMediaFiles: () => {
      promoteAttempts.push(Context.current().info.attempt);
      return Promise.reject(
        Object.assign(
          new Error("Acquisition attempt filePlan failed schema validation"),
          { name: "CorruptFilePlanError", reason: "needs_owner_review" },
        ),
      );
    },
    onFinish: (payload) => {
      finishCalls.push(payload);
    },
    verify: async (handle) => {
      await expect(handle.result()).resolves.toEqual({
        status: "blocked",
        reason: "needs_owner_review",
      });
    },
  });
  expect(promoteAttempts).toEqual([1]);
  expect(finishCalls).toEqual([
    {
      operationId: input.operationId,
      status: "failed",
      reason: "needs_owner_review",
    },
  ]);
}, 60_000);
