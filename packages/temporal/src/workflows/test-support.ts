import type { WorkflowHandle } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker, type WorkerOptions } from "@temporalio/worker";
import { afterAll, beforeAll } from "vitest";
import { attachTemporalEnvironmentLease } from "#lib/fixtures/temporal-lease.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

export function setupWorkflowTestEnvironment(): () => TestWorkflowEnvironment {
  let environment: TestWorkflowEnvironment | undefined;
  beforeAll(async () => {
    environment = await TestWorkflowEnvironment.createTimeSkipping();
  }, 60_000);
  afterAll(async () => {
    await environment?.teardown();
    environment = undefined;
  });
  return () => {
    if (environment === undefined)
      throw new Error("Workflow test environment is not initialized");
    return environment;
  };
}

export async function createWorkflowTestWorker(
  environment: TestWorkflowEnvironment,
  workflowsPath: string,
): Promise<Worker> {
  await attachTemporalEnvironmentLease(environment);
  return await Worker.create({
    connection: environment.nativeConnection,
    taskQueue: TASK_QUEUES.WORKFLOWS,
    workflowBundle: await workflowBundleFor(workflowsPath),
  });
}

export async function replayWorkflowHistory(
  workflowsPath: string,
  handle: Pick<WorkflowHandle, "fetchHistory">,
): Promise<void> {
  await Worker.runReplayHistory(
    { workflowBundle: await workflowBundleFor(workflowsPath) },
    await handle.fetchHistory(),
  );
}

export function createReportCapture(reportRunId: string): {
  reports: unknown[];
  deliverActivityReport: (input: unknown) => {
    accepted: boolean;
    duplicate: boolean;
    reportRunId: string;
  };
} {
  const reports: unknown[] = [];
  const deliverActivityReport = (input: unknown) => {
    reports.push(input);
    return { accepted: true, duplicate: false, reportRunId };
  };
  return { reports, deliverActivityReport };
}

function observeWorkflowResult<T>(workflowResult: Promise<T>): {
  state: { outcome: "pending" | "fulfilled" | "rejected" };
  promise: Promise<T>;
} {
  const state: { outcome: "pending" | "fulfilled" | "rejected" } = {
    outcome: "pending",
  };
  const promise = (async () => {
    try {
      const value = await workflowResult;
      state.outcome = "fulfilled";
      return value;
    } catch (error: unknown) {
      state.outcome = "rejected";
      throw error;
    }
  })();
  return { state, promise };
}

export async function runWorkflowWithActivityWorker<T>(
  environment: TestWorkflowEnvironment,
  options: {
    namespace?: string;
    activityTaskQueue: string;
    workflowPath: string;
    activities: NonNullable<WorkerOptions["activities"]>;
    /** Activities the Workflow routes to other task queues. */
    otherActivityWorkers?: {
      taskQueue: string;
      activities: NonNullable<WorkerOptions["activities"]>;
    }[];
    execute: () => Promise<T>;
  },
): Promise<T> {
  const workflowWorker = await Worker.create({
    connection: environment.nativeConnection,
    namespace: options.namespace ?? "default",
    taskQueue: TASK_QUEUES.WORKFLOWS,
    workflowBundle: await workflowBundleFor(options.workflowPath),
  });
  const activityWorkers = await Promise.all(
    [
      { taskQueue: options.activityTaskQueue, activities: options.activities },
      ...(options.otherActivityWorkers ?? []),
    ].map(
      async ({ taskQueue, activities }) =>
        await Worker.create({
          connection: environment.nativeConnection,
          namespace: options.namespace ?? "default",
          taskQueue,
          activities,
        }),
    ),
  );
  const activityRuns = activityWorkers.map((worker) => worker.run());
  try {
    const observed = observeWorkflowResult(options.execute());
    try {
      return await workflowWorker.runUntil(observed.promise);
    } catch {
      return await observed.promise;
    }
  } finally {
    for (const worker of activityWorkers) worker.shutdown();
    await Promise.all(activityRuns);
  }
}

export async function runWithReportWorker(
  testEnvironment: TestWorkflowEnvironment,
  primaryWorker: Worker,
  deliverActivityReport: (input: never) => unknown,
  options: {
    reportTaskQueue: string;
    runWorkflow: () => Promise<unknown>;
  },
): Promise<unknown> {
  const reportWorker = await Worker.create({
    connection: testEnvironment.nativeConnection,
    taskQueue: options.reportTaskQueue,
    activities: { deliverActivityReport },
  });
  const reportRun = reportWorker.run();
  try {
    const observed = observeWorkflowResult(options.runWorkflow());
    try {
      return await primaryWorker.runUntil(observed.promise);
    } catch (error: unknown) {
      // The SDK can report a worker-thread shutdown race after the workflow
      // result has already settled when two workers share a test server. A
      // worker failure before successful workflow completion must propagate.
      if (observed.state.outcome === "fulfilled") {
        return await observed.promise;
      }
      throw error;
    }
  } finally {
    reportWorker.shutdown();
    await reportRun;
  }
}
