import type { WorkflowHandle } from "@temporalio/client";
import { defaultPayloadConverter } from "@temporalio/common";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker, type WorkerOptions } from "@temporalio/worker";
import type { RamPoolTrimObservation } from "#shared/ci-ram/ci-ram-pool-trim.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

type Activities = NonNullable<WorkerOptions["activities"]>;

/** Runs a Workflow worker beside fake repo-automation and infra Activities. */
export async function withMaintenanceWorkers<T>(
  environment: TestWorkflowEnvironment,
  options: {
    workflowsPath: string;
    repo: Activities;
    infra: Activities;
  },
  run: () => Promise<T>,
): Promise<T> {
  const connection = environment.nativeConnection;
  const workflows = await Worker.create({
    connection,
    taskQueue: TASK_QUEUES.WORKFLOWS,
    workflowBundle: await workflowBundleFor(options.workflowsPath),
    // No sticky cache, so the next worker picks the execution up at once.
    maxCachedWorkflows: 0,
  });
  const repo = await Worker.create({
    connection,
    taskQueue: TASK_QUEUES.REPO_AUTOMATION,
    activities: options.repo,
  });
  const infra = await Worker.create({
    connection,
    taskQueue: TASK_QUEUES.INFRA,
    activities: options.infra,
  });
  return workflows.runUntil(repo.runUntil(infra.runUntil(run())));
}

type History = Awaited<ReturnType<WorkflowHandle["fetchHistory"]>>;

/** Patch IDs in the order the history recorded their markers. */
export function patchIds(history: History): unknown[] {
  return (history.events ?? []).flatMap((event) => {
    const marker = event.markerRecordedEventAttributes;
    return marker?.markerName === "core_patch"
      ? (marker.details?.["patch-data"]?.payloads ?? []).map(
          (payload) =>
            defaultPayloadConverter.fromPayload<{ id: unknown }>(payload).id,
        )
      : [];
  });
}

/**
 * Infra trim Activities for coordinator tests about other streams: the RAM
 * pool reads as absent, so no trim is ever requested.
 */
export const idleRamPoolTrim = {
  observeCiRamPoolTrim: (): RamPoolTrimObservation => ({
    observedAt: new Date().toISOString(),
    route: {
      state: "absent",
      poolGuid: "-",
      residentBytes: "0",
      allocBytes: "0",
      publishedAt: String(Math.floor(Date.now() / 1000)),
    },
    trim: "idle",
  }),
  requestCiRamPoolTrim: (): never => {
    throw new Error("No trim is expected for an absent RAM pool");
  },
};

/**
 * Serves {@link idleRamPoolTrim} on the infra queue until the returned stop
 * function is called.
 */
export async function serveIdleRamPoolTrim(
  environment: TestWorkflowEnvironment,
): Promise<() => Promise<void>> {
  const infra = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue: TASK_QUEUES.INFRA,
    activities: idleRamPoolTrim,
  });
  const running = infra.run();
  return async () => {
    infra.shutdown();
    await running;
  };
}
