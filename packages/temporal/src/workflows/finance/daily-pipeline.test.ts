import { ApplicationFailure } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  financeActivityInternals,
  type financeActivities,
} from "#activities/finance/index.ts";
import { FINANCE_SCHEDULES } from "#schedules/monarch-export-schedule.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { billingAndFinanceWorkflows } from "#workflows/billing/exports.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

const { CONNECTOR_AUTH_ERROR_TYPE, CONNECTOR_DRIFT_ERROR_TYPE } =
  financeActivityInternals;
const { financeDailyPipelineWorkflow, mailboxSafetySweepWorkflow } =
  billingAndFinanceWorkflows;
type FinanceActivities = typeof financeActivities;
type TriggerConnectorSyncResult = Awaited<
  ReturnType<FinanceActivities["triggerConnectorSync"]>
>;
type PollMailboxSinceCursorResult = Awaited<
  ReturnType<FinanceActivities["pollMailboxSinceCursor"]>
>;
type RunDailyEnrichmentResult = Awaited<
  ReturnType<FinanceActivities["runDailyEnrichment"]>
>;
type VerifyAdapterHealthResult = Awaited<
  ReturnType<FinanceActivities["verifyAdapterHealth"]>
>;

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

function mockActivities(
  overrides: Partial<FinanceActivities> = {},
): FinanceActivities {
  return {
    triggerConnectorSync: () => Promise.resolve(SAMPLE_SYNC),
    getMailboxCursor: () => Promise.resolve({ cursor: 10 }),
    pollMailboxSinceCursor: () => Promise.resolve(SAMPLE_MAILBOX),
    runDailyEnrichment: () => Promise.resolve(SAMPLE_ENRICHMENT),
    verifyAdapterHealth: () => Promise.resolve(SAMPLE_HEALTH),
    ...overrides,
  };
}

describe("financeDailyPipelineWorkflow", () => {
  test("resumes from persisted cursor when {} is passed and drains multiple pages", async () => {
    const order: string[] = [];
    const cursorsSeen: number[] = [];

    const outcome = await runFinanceWorkflow({
      activities: mockActivities({
        triggerConnectorSync: () => {
          order.push("sync");
          return Promise.resolve(SAMPLE_SYNC);
        },
        getMailboxCursor: () => {
          order.push("cursor");
          return Promise.resolve({ cursor: 40 });
        },
        pollMailboxSinceCursor: (input) => {
          order.push("mailbox");
          const cursor = input?.cursorEventSeq ?? 0;
          cursorsSeen.push(cursor);
          if (cursor === 40) {
            return Promise.resolve({
              previousCursor: 40,
              nextCursor: 50,
              messagesFetched: 10,
              financeRelevantCount: 2,
              ingestedCount: 2,
              hasMore: true,
            });
          }
          return Promise.resolve({
            previousCursor: 50,
            nextCursor: 55,
            messagesFetched: 5,
            financeRelevantCount: 1,
            ingestedCount: 1,
            hasMore: false,
          });
        },
        runDailyEnrichment: (enrichmentInput) => {
          order.push("enrichment");
          expect(enrichmentInput?.connectorSyncRunId).toBe("sync-run-1");
          expect(enrichmentInput?.mailboxCursor).toBe(55);
          return Promise.resolve(SAMPLE_ENRICHMENT);
        },
        verifyAdapterHealth: (healthInput) => {
          order.push("health");
          expect(healthInput?.syncResult?.runId).toBe("sync-run-1");
          return Promise.resolve(SAMPLE_HEALTH);
        },
      }),
      execute: () =>
        testEnv.client.workflow.execute(financeDailyPipelineWorkflow, {
          taskQueue: TASK_QUEUES.WORKFLOWS,
          workflowId: "test-finance-daily-pipeline-happy",
          args: [{}],
        }),
    });

    expect(order).toEqual([
      "sync",
      "cursor",
      "mailbox",
      "mailbox",
      "enrichment",
      "health",
    ]);
    expect(cursorsSeen).toEqual([40, 50]);
    expect(outcome.sync).toEqual(SAMPLE_SYNC);
    expect(outcome.mailbox).toEqual({
      previousCursor: 40,
      nextCursor: 55,
      messagesFetched: 15,
      financeRelevantCount: 3,
      ingestedCount: 3,
      hasMore: false,
    });
    expect(outcome.enrichment).toEqual(SAMPLE_ENRICHMENT);
    expect(outcome.health).toEqual(SAMPLE_HEALTH);
  }, 30_000);

  test("does not retry ConnectorAuthError or ConnectorDriftError", async () => {
    for (const [id, errType, msg] of [
      ["auth", CONNECTOR_AUTH_ERROR_TYPE, "Token revoked"],
      ["drift", CONNECTOR_DRIFT_ERROR_TYPE, "GraphQL schema changed"],
    ] as const) {
      let attempts = 0;
      await expect(
        runFinanceWorkflow({
          activities: mockActivities({
            triggerConnectorSync: () => {
              attempts += 1;
              return Promise.reject(
                ApplicationFailure.nonRetryable(msg, errType),
              );
            },
          }),
          execute: () =>
            testEnv.client.workflow.execute(financeDailyPipelineWorkflow, {
              taskQueue: TASK_QUEUES.WORKFLOWS,
              workflowId: `test-finance-daily-${id}-nonretryable`,
            }),
        }),
      ).rejects.toThrow();
      expect(attempts).toBe(1);
    }
  }, 30_000);

  test("retries transient network failures and succeeds on recovery", async () => {
    let attempts = 0;

    const outcome = await runFinanceWorkflow({
      activities: mockActivities({
        triggerConnectorSync: () => {
          attempts += 1;
          if (attempts < 2) {
            return Promise.reject(new Error("ECONNRESET"));
          }
          return Promise.resolve(SAMPLE_SYNC);
        },
      }),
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
  test("resumes from persisted cursor when {} is passed and drains multiple batches", async () => {
    let enrichmentCalls = 0;
    const cursorsSeen: number[] = [];

    const outcome = await runFinanceWorkflow({
      activities: {
        triggerConnectorSync: () => Promise.resolve(SAMPLE_SYNC),
        getMailboxCursor: () => Promise.resolve({ cursor: 100 }),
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
          args: [{}],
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
    expect(FINANCE_SCHEDULES).toHaveLength(2);
    expect(FINANCE_SCHEDULES.map((s) => s.id)).toEqual([
      "finance-daily-pipeline",
      "finance-mailbox-safety-sweep",
    ]);
    for (const schedule of FINANCE_SCHEDULES) {
      expect(schedule.initialPauseNote).toContain(
        "Paused until FINANCE_ACTIVE is enabled",
      );
      expect(schedule.taskQueue).toBe(TASK_QUEUES.WORKFLOWS);
    }
  });
});
