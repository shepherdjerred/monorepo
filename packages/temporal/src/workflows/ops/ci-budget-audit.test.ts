import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { CiBudgetAuditResult } from "#activities/ops/ci-budget-audit/types.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { runCiBudgetAuditWorkflow } from "#workflows/index.ts";
import { runWorkflowWithActivityWorker } from "#workflows/test-support.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

const WORKFLOW_ENTRY_PATH = new URL("../index.ts", import.meta.url).pathname;

function buildAuditResult(breachCount: number): CiBudgetAuditResult {
  return {
    isoWeek: "2026-W52",
    windowStartIso: "2026-12-14T16:00:00.000Z",
    windowEndIso: "2026-12-21T16:00:00.000Z",
    breachCount,
    trackerWritesPaused: false,
    degradedSources: [],
    actions:
      breachCount === 0
        ? []
        : [
            {
              category: "slow-verify-task",
              dedupeKey: "ci-budget:slow-verify-task",
              action: "created",
              issue: "AI-2201",
            },
          ],
    summary: {
      verifyRunsAnalyzed: 24,
      verifyP50Seconds: 310,
      laneSamplesAnalyzed: 68,
      stepLogsInspected: 42,
      mergedPrCount: 28,
      mergeTrainActiveHours: 4.5,
      mergeTrainThroughputPrsPerHour: 6.22,
      mergeTrainWastedVerifyHoursPerPr: 0.25,
    },
  };
}

async function runAuditScenario(
  env: TestWorkflowEnvironment,
  activityImpl: () => Promise<CiBudgetAuditResult>,
  label: string,
) {
  const workflowId = `ci-budget-audit-${label}-${crypto.randomUUID()}`;
  const result = await runWorkflowWithActivityWorker(env, {
    activityTaskQueue: TASK_QUEUES.OPS,
    workflowPath: WORKFLOW_ENTRY_PATH,
    activities: { runCiBudgetAudit: activityImpl },
    execute: () =>
      env.client.workflow.execute(runCiBudgetAuditWorkflow, {
        args: [],
        taskQueue: TASK_QUEUES.WORKFLOWS,
        workflowId,
      }),
  });
  const history = await env.client.workflow
    .getHandle(workflowId)
    .fetchHistory();
  return { result, history };
}

describe("runCiBudgetAuditWorkflow", () => {
  let env: TestWorkflowEnvironment | undefined;

  beforeAll(async () => {
    env = await TestWorkflowEnvironment.createTimeSkipping();
  }, 60_000);

  afterAll(async () => {
    await env?.teardown();
  });

  test("routes runCiBudgetAudit to ops queue and passes deterministic replay", async () => {
    if (env === undefined) {
      throw new Error("Temporal test environment not initialized");
    }
    const expected = buildAuditResult(1);
    let invocations = 0;

    const { result, history } = await runAuditScenario(
      env,
      () => {
        invocations += 1;
        return Promise.resolve(expected);
      },
      "replay",
    );

    expect(result).toEqual(expected);
    expect(invocations).toBe(1);
    const queues = history.events?.flatMap(
      (ev) => ev.activityTaskScheduledEventAttributes?.taskQueue?.name ?? [],
    );
    expect(queues).toEqual([TASK_QUEUES.OPS]);

    const workflowBundle = await workflowBundleFor(WORKFLOW_ENTRY_PATH);
    await Worker.runReplayHistory({ workflowBundle }, history);
  }, 60_000);

  test("retries transient failure once and succeeds on second attempt", async () => {
    if (env === undefined) {
      throw new Error("Temporal test environment not initialized");
    }
    const expected = buildAuditResult(0);
    let invocations = 0;

    const { result } = await runAuditScenario(
      env,
      () => {
        invocations += 1;
        if (invocations === 1) {
          return Promise.reject(new Error("transient Woodpecker 502"));
        }
        return Promise.resolve(expected);
      },
      "retry",
    );

    expect(result).toEqual(expected);
    expect(invocations).toBe(2);
  }, 60_000);
});
