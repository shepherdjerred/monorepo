import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ActivityFailure } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import type {
  DataDragonUpdateInput,
  DataDragonUpdateResult,
  DataDragonVersionState,
} from "#shared/data-dragon-types.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { runScoutDataDragonWeeklyRefresh } from "#workflows/index.ts";
import { runWithReportWorker } from "#workflows/test-support.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

const VERSION_STATE: DataDragonVersionState = {
  currentVersion: "16.15.0",
  latestVersion: "16.15.1",
  updateRequired: true,
};

type RecordFailureInput = Partial<DataDragonVersionState> & {
  mode: string;
  reason: string;
};

let testEnvironment: TestWorkflowEnvironment;

beforeAll(async () => {
  testEnvironment = await TestWorkflowEnvironment.createTimeSkipping();
}, 60_000);

afterAll(async () => {
  await testEnvironment.teardown();
});

async function runWeeklyRefreshScenario(options: {
  workflowIdPrefix: string;
  getDataDragonVersionState: () => DataDragonVersionState;
  updateDataDragon?: (input: DataDragonUpdateInput) => DataDragonUpdateResult;
  recordDataDragonFailure?: (input: RecordFailureInput) => void;
  deliverActivityReport?: (input: unknown) => unknown;
}): Promise<{
  recorded: RecordFailureInput[];
  reports: unknown[];
  failure: unknown;
}> {
  const recorded: RecordFailureInput[] = [];
  const reports: unknown[] = [];
  const taskQueue = TASK_QUEUES.SCOUT;
  const reportTaskQueue = `scout-data-dragon-test-reports-${crypto.randomUUID()}`;
  const deliverActivityReport =
    options.deliverActivityReport ??
    ((input: unknown) => {
      reports.push(input);
      return { accepted: true, duplicate: false, reportRunId: "report-1" };
    });
  const worker = await Worker.create({
    connection: testEnvironment.nativeConnection,
    taskQueue,
    workflowBundle: await workflowBundleFor(
      new URL("../index.ts", import.meta.url).pathname,
    ),
    activities: {
      getDataDragonVersionState: options.getDataDragonVersionState,
      ...(options.updateDataDragon === undefined
        ? {}
        : { updateDataDragon: options.updateDataDragon }),
      recordDataDragonFailure:
        options.recordDataDragonFailure ??
        ((input: RecordFailureInput): void => {
          recorded.push(input);
        }),
      deliverActivityReport,
    },
  });

  let failure: unknown;
  try {
    await runWithReportWorker(testEnvironment, worker, deliverActivityReport, {
      reportTaskQueue,
      runWorkflow: () =>
        testEnvironment.client.workflow.execute(
          runScoutDataDragonWeeklyRefresh,
          {
            args: [reportTaskQueue],
            taskQueue,
            workflowId: `${options.workflowIdPrefix}-${crypto.randomUUID()}`,
          },
        ),
    });
  } catch (error: unknown) {
    failure = error;
  }
  return { recorded, reports, failure };
}

function runWithFailingUpdate(updateError: Error): Promise<{
  recorded: RecordFailureInput[];
  reports: unknown[];
  failure: unknown;
}> {
  return runWeeklyRefreshScenario({
    workflowIdPrefix: "scout-data-dragon-failure",
    getDataDragonVersionState: () => VERSION_STATE,
    updateDataDragon: (): never => {
      throw updateError;
    },
  });
}

describe("runScoutDataDragonWeeklyRefresh terminal-failure recording", () => {
  test("records the granular reason from the activity cause chain and re-throws", async () => {
    const { recorded, reports, failure } = await runWithFailingUpdate(
      new Error(
        "Command failed (gh pr create --repo shepherdjerred/monorepo): exit 1 <redacted>",
      ),
    );

    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      mode: "weekly-refresh",
      reason: "pr-create-failed",
      currentVersion: VERSION_STATE.currentVersion,
      latestVersion: VERSION_STATE.latestVersion,
    });
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      execution: "failed",
      verdict: "inconclusive",
    });

    // The workflow re-throws after recording, so the execution still fails
    // with the underlying ActivityFailure — recording must not swallow it.
    if (!(failure instanceof Error)) {
      throw new TypeError("Expected workflow execution to fail");
    }
    expect(failure.cause).toBeInstanceOf(ActivityFailure);
  }, 30_000);

  test("does not record an updater failure when only report delivery fails", async () => {
    const { recorded, failure } = await runWeeklyRefreshScenario({
      workflowIdPrefix: "scout-data-dragon-delivery",
      getDataDragonVersionState: () => VERSION_STATE,
      updateDataDragon: (
        input: DataDragonUpdateInput,
      ): DataDragonUpdateResult => ({
        ...input,
        changedFiles: ["packages/scout-for-lol/data/version.json"],
        branchName: "chore/data-dragon-16.15.1",
        commitHash: "abc1234",
        prUrl: "https://github.com/shepherdjerred/monorepo/pull/1",
        outcome: "success",
        reason: "pr-created",
      }),
      deliverActivityReport: (): never => {
        throw new Error("report delivery unavailable");
      },
    });

    // The updater succeeded; only delivery failed. Recording a failure here
    // would emit outcome="failed" and fire ScoutDataDragonUpdateFailed.
    expect(recorded).toEqual([]);
    expect(failure).toBeInstanceOf(Error);
  }, 30_000);

  test("labels a message-less kill (OOM/timeout) as exception", async () => {
    const { recorded, failure } = await runWithFailingUpdate(
      new Error("activity StartToClose timeout"),
    );

    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.reason).toBe("exception");
    expect(failure).toBeInstanceOf(Error);
  }, 30_000);

  test("records failure metrics even when getDataDragonVersionState fails before state is known", async () => {
    const { recorded, reports, failure } = await runWeeklyRefreshScenario({
      workflowIdPrefix: "scout-data-dragon-version-state-failure",
      getDataDragonVersionState: (): never => {
        throw new Error("getaddrinfo EAI_AGAIN raw.githubusercontent.com");
      },
    });

    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toEqual({
      mode: "weekly-refresh",
      reason: "exception",
    });
    expect(reports).toHaveLength(1);
    expect(failure).toBeInstanceOf(Error);
  }, 30_000);

  test("still delivers the failure report and rethrows the original error if recordDataDragonFailure fails", async () => {
    const { reports, failure } = await runWeeklyRefreshScenario({
      workflowIdPrefix: "scout-data-dragon-record-failure-throws",
      getDataDragonVersionState: (): never => {
        throw new Error("version-lookup-boom");
      },
      recordDataDragonFailure: (): never => {
        throw new Error("pushgateway-unavailable");
      },
    });

    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      execution: "failed",
      verdict: "inconclusive",
    });
    if (!(failure instanceof Error)) {
      throw new TypeError("Expected workflow execution to fail");
    }
    expect(failure.cause).toBeInstanceOf(ActivityFailure);
    expect(
      failure.cause instanceof ActivityFailure
        ? failure.cause.cause?.message
        : undefined,
    ).toBe("version-lookup-boom");
  }, 30_000);
});
