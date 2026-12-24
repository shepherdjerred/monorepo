import { expect, test } from "vitest";
import type {
  LlmPriceBackfillPage,
  LlmPriceBackfillPosition,
} from "#activities/ops/llm/backfill-llm-prices.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  runLlmBudgetTotalsCheck,
  runLlmPriceBackfill,
} from "#workflows/index.ts";
import {
  runWorkflowWithActivityWorker,
  setupWorkflowTestEnvironment,
} from "#workflows/test-support.ts";

const workflowPath = new URL("../index.ts", import.meta.url).pathname;
const environment = setupWorkflowTestEnvironment();

test("follows the cursor to the end and adds up the pages", async () => {
  const position: LlmPriceBackfillPosition = {
    created_at: "2026-12-01T00:00:00Z",
    id: "00000000-0000-4000-8000-000000000001",
  };
  const asked: (LlmPriceBackfillPosition | null)[] = [];
  const result = await runWorkflowWithActivityWorker(environment(), {
    activityTaskQueue: TASK_QUEUES.INFRA,
    workflowPath,
    activities: {
      backfillLlmPricesPage: (
        after: LlmPriceBackfillPosition | null,
      ): Promise<LlmPriceBackfillPage> => {
        asked.push(after);
        return Promise.resolve({
          dry_run: false,
          scanned: 1000,
          priced: 400,
          api_usd: 1.5,
          subscription_equivalent_usd: 2,
          next: after === null ? position : null,
        });
      },
    },
    execute: async () =>
      await environment().client.workflow.execute(runLlmPriceBackfill, {
        taskQueue: TASK_QUEUES.WORKFLOWS,
        workflowId: `test-llm-price-backfill-${crypto.randomUUID()}`,
      }),
  });
  expect(asked).toEqual([null, position]);
  expect(result).toEqual({
    scanned: 2000,
    priced: 800,
    apiUsd: 3,
    subscriptionEquivalentUsd: 4,
    complete: true,
  });
});

test("returns what the check of budget totals found", async () => {
  const found = { checked: 9, different: 2 };
  const result = await runWorkflowWithActivityWorker(environment(), {
    activityTaskQueue: TASK_QUEUES.INFRA,
    workflowPath,
    activities: { checkLlmBudgetTotals: () => Promise.resolve(found) },
    execute: async () =>
      await environment().client.workflow.execute(runLlmBudgetTotalsCheck, {
        taskQueue: TASK_QUEUES.WORKFLOWS,
        workflowId: `test-llm-budget-totals-check-${crypto.randomUUID()}`,
      }),
  });
  expect(result).toEqual(found);
});
