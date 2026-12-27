import { ApplicationFailure } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { FinanceActivities } from "#activities/finance/index.ts";
import {
  FINANCE_DAILY_PIPELINE_SCHEDULE,
  FINANCE_SCHEDULES,
  MAILBOX_SAFETY_SWEEP_SCHEDULE,
} from "#schedules/finance/index.ts";
import {
  CONNECTOR_AUTH_ERROR_TYPE,
  CONNECTOR_DRIFT_ERROR_TYPE,
  type PollMailboxSinceCursorResult,
  type RunDailyEnrichmentResult,
  type TriggerConnectorSyncResult,
  type VerifyAdapterHealthResult,
} from "#shared/finance/contracts.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";
import { financeDailyPipelineWorkflow } from "./daily-pipeline.ts";
import { mailboxSafetySweepWorkflow } from "./mailbox-safety-sweep.ts";

let testEnv: TestWorkflowEnvironment;

beforeAll(async () => {
  testEnv = await TestWorkflowEnvironment.createTimeSkipping();
}, 60_000);

afterAll(async () => {
  await testEnv.teardown();
});

const WORKFLOWS_INDEX = new URL("../index.ts", import.meta.url).pathname;

async function runFinanceWorkflow<T>(input: {
  readonly activities: FinanceActivities;
  readonly execute: () => Promise<T>;
}): Promise<T> {
  const workflowWorker = await Worker.create({
    connection: testEnv.nativeConnection,
    taskQueue: TASK_QUEUES.WORKFLOWS,
    workflowBundle: await workflowBundleFor(WORKFLOWS_INDEX),
  });
  const financeWorker = await Worker.create({
    connection: testEnv.nativeConnection,
    taskQueue: TASK_QUEUES.FINANCE,
    activities: input.activities,
  });

  return await workflowWorker.runUntil(() =>
    financeWorker.runUntil(input.execute),
  );
}

const SAMPLE_SYNC: TriggerConnectorSyncResult = {
  runId: "sync-run-1",
  syncedAt: "2026-12-26T13:30:00.000Z",
  results: [
    {
      connector: "simplefin",
      tier: 1,
      status: "synced",
      transactionsIngested: 5,
      balancesUpdated: 2,
    },
  ],
  totalTransactionsIngested: 5,
  totalBalancesUpdated: 2,
  authFailures: [],
  driftFailures: [],
};

const SAMPLE_MAILBOX: PollMailboxSinceCursorResult = {
  previousCursor: 10,
  nextCursor: 15,
  messagesFetched: 5,
  financeRelevantCount: 2,
  ingestedCount: 2,
  hasMore: false,
};

const SAMPLE_ENRICHMENT: RunDailyEnrichmentResult = {
  enrichedAt: "2026-12-26T13:32:00.000Z",
  transactionsProcessed: 7,
  tier1Categorized: 5,
  tier2Categorized: 1,
  tier3Categorized: 1,
  uncategorizedRemaining: 0,
};

const SAMPLE_HEALTH: VerifyAdapterHealthResult = {
  checkedAt: "2026-12-26T13:33:00.000Z",
  overallStatus: "healthy",
  adapters: [
    {
      connector: "simplefin",
      tier: 1,
      healthy: true,
      status: "ok",
      lastSuccessAt: "2026-12-26T13:30:00.000Z",
    },
  ],
  summaryMarkdown: "**Finance Adapter Health:** `healthy` (1/1 healthy)",
};

describe("financeDailyPipelineWorkflow", () => {
  test("orchestrates sync -> mailbox -> enrichment -> health in order", async () => {
    const order: string[] = [];

    const outcome = await runFinanceWorkflow({
      activities: {
        triggerConnectorSync: () => {
          order.push("sync");
          return Promise.resolve(SAMPLE_SYNC);
        },
        pollMailboxSinceCursor: () => {
          order.push("mailbox");
          return Promise.resolve(SAMPLE_MAILBOX);
        },
        runDailyEnrichment: (enrichmentInput) => {
          order.push("enrichment");
          expect(enrichmentInput?.connectorSyncRunId).toBe("sync-run-1");
          expect(enrichmentInput?.mailboxCursor).toBe(15);
          return Promise.resolve(SAMPLE_ENRICHMENT);
        },
        verifyAdapterHealth: (healthInput) => {
          order.push("health");
          expect(healthInput?.syncResult?.runId).toBe("sync-run-1");
          return Promise.resolve(SAMPLE_HEALTH);
        },
      },
      execute: () =>
        testEnv.client.workflow.execute(financeDailyPipelineWorkflow, {
          taskQueue: TASK_QUEUES.WORKFLOWS,
          workflowId: "test-finance-daily-pipeline-happy",
          args: [{ initialMailboxCursor: 10 }],
        }),
    });

    expect(order).toEqual(["sync", "mailbox", "enrichment", "health"]);
    expect(outcome.sync).toEqual(SAMPLE_SYNC);
    expect(outcome.mailbox).toEqual(SAMPLE_MAILBOX);
    expect(outcome.enrichment).toEqual(SAMPLE_ENRICHMENT);
    expect(outcome.health).toEqual(SAMPLE_HEALTH);
  }, 30_000);

  test("does not retry ConnectorAuthError or ConnectorDriftError", async () => {
    let authAttempts = 0;
    await expect(
      runFinanceWorkflow({
        activities: {
          triggerConnectorSync: () => {
            authAttempts += 1;
            return Promise.reject(
              ApplicationFailure.nonRetryable(
                "Token revoked",
                CONNECTOR_AUTH_ERROR_TYPE,
              ),
            );
          },
          pollMailboxSinceCursor: () => Promise.resolve(SAMPLE_MAILBOX),
          runDailyEnrichment: () => Promise.resolve(SAMPLE_ENRICHMENT),
          verifyAdapterHealth: () => Promise.resolve(SAMPLE_HEALTH),
        },
        execute: () =>
          testEnv.client.workflow.execute(financeDailyPipelineWorkflow, {
            taskQueue: TASK_QUEUES.WORKFLOWS,
            workflowId: "test-finance-daily-auth-nonretryable",
          }),
      }),
    ).rejects.toThrow();
    expect(authAttempts).toBe(1);

    let driftAttempts = 0;
    await expect(
      runFinanceWorkflow({
        activities: {
          triggerConnectorSync: () => {
            driftAttempts += 1;
            return Promise.reject(
              ApplicationFailure.nonRetryable(
                "GraphQL schema changed",
                CONNECTOR_DRIFT_ERROR_TYPE,
              ),
            );
          },
          pollMailboxSinceCursor: () => Promise.resolve(SAMPLE_MAILBOX),
          runDailyEnrichment: () => Promise.resolve(SAMPLE_ENRICHMENT),
          verifyAdapterHealth: () => Promise.resolve(SAMPLE_HEALTH),
        },
        execute: () =>
          testEnv.client.workflow.execute(financeDailyPipelineWorkflow, {
            taskQueue: TASK_QUEUES.WORKFLOWS,
            workflowId: "test-finance-daily-drift-nonretryable",
          }),
      }),
    ).rejects.toThrow();
    expect(driftAttempts).toBe(1);
  }, 30_000);

  test("retries transient network failures and succeeds on recovery", async () => {
    let attempts = 0;

    const outcome = await runFinanceWorkflow({
      activities: {
        triggerConnectorSync: () => {
          attempts += 1;
          if (attempts < 2) {
            return Promise.reject(new Error("ECONNRESET"));
          }
          return Promise.resolve(SAMPLE_SYNC);
        },
        pollMailboxSinceCursor: () => Promise.resolve(SAMPLE_MAILBOX),
        runDailyEnrichment: () => Promise.resolve(SAMPLE_ENRICHMENT),
        verifyAdapterHealth: () => Promise.resolve(SAMPLE_HEALTH),
      },
      execute: () =>
        testEnv.client.workflow.execute(financeDailyPipelineWorkflow, {
          taskQueue: TASK_QUEUES.WORKFLOWS,
          workflowId: "test-finance-daily-transient-retry",
        }),
    });

    expect(attempts).toBe(2);
    expect(outcome.sync.runId).toBe("sync-run-1");
  }, 30_000);
});

describe("mailboxSafetySweepWorkflow", () => {
  test("drains multiple batches monotonically and triggers enrichment when events are ingested", async () => {
    let enrichmentCalls = 0;
    const cursorsSeen: number[] = [];

    const outcome = await runFinanceWorkflow({
      activities: {
        triggerConnectorSync: () => Promise.resolve(SAMPLE_SYNC),
        pollMailboxSinceCursor: (input) => {
          const cursor = input?.cursorEventSeq ?? 0;
          cursorsSeen.push(cursor);
          if (cursor === 100) {
            return Promise.resolve({
              previousCursor: 100,
              nextCursor: 150,
              messagesFetched: 50,
              financeRelevantCount: 3,
              ingestedCount: 3,
              hasMore: true,
            });
          }
          return Promise.resolve({
            previousCursor: 150,
            nextCursor: 162,
            messagesFetched: 12,
            financeRelevantCount: 1,
            ingestedCount: 1,
            hasMore: false,
          });
        },
        runDailyEnrichment: () => {
          enrichmentCalls += 1;
          return Promise.resolve(SAMPLE_ENRICHMENT);
        },
        verifyAdapterHealth: () => Promise.resolve(SAMPLE_HEALTH),
      },
      execute: () =>
        testEnv.client.workflow.execute(mailboxSafetySweepWorkflow, {
          taskQueue: TASK_QUEUES.WORKFLOWS,
          workflowId: "test-finance-mailbox-sweep",
          args: [{ cursorEventSeq: 100, maxBatches: 5 }],
        }),
    });

    expect(cursorsSeen).toEqual([100, 150]);
    expect(enrichmentCalls).toBe(1);
    expect(outcome).toMatchObject({
      batchesProcessed: 2,
      initialCursor: 100,
      finalCursor: 162,
      totalMessagesFetched: 62,
      totalFinanceRelevant: 4,
      totalIngested: 4,
      enrichmentTriggered: true,
    });
  }, 30_000);
});

describe("FINANCE_SCHEDULES", () => {
  test("declares daily pipeline and mailbox safety sweep paused by default", () => {
    expect(FINANCE_SCHEDULES).toEqual([
      FINANCE_DAILY_PIPELINE_SCHEDULE,
      MAILBOX_SAFETY_SWEEP_SCHEDULE,
    ]);
    for (const schedule of FINANCE_SCHEDULES) {
      expect(schedule.initialPauseNote).toContain(
        "Paused until FINANCE_ACTIVE is enabled",
      );
      expect(schedule.taskQueue).toBe(TASK_QUEUES.WORKFLOWS);
    }
  });
});
