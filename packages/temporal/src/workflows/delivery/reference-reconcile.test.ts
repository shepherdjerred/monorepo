import { TestWorkflowEnvironment } from "@temporalio/testing";
import { ApplicationFailure } from "@temporalio/common";
import { Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, test } from "vitest";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  createDeliveryWorkers,
  quietDispatchActivities,
} from "#workflows/testing/delivery-workers.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

let environment: TestWorkflowEnvironment;

beforeAll(async () => {
  environment = await TestWorkflowEnvironment.createTimeSkipping();
}, 60_000);

afterAll(async () => {
  await environment.teardown();
});

test("a busy reference stays pending and a later dispatch tick reconciles it", async () => {
  const calls: string[] = [];
  let sweeps = 0;
  const { workflows, activities } = await createDeliveryWorkers(environment, {
    ...quietDispatchActivities(),
    qualifyDeliveryBuilds: () => {
      calls.push("qualify");
    },
    dispatchPendingDeliveries: () => ({ submitted: 0 }),
    reconcileQualifiedReferences: () => {
      calls.push("references");
      return ++sweeps === 1
        ? { processed: 0, waiting: 1 }
        : { processed: 1, waiting: 0 };
    },
  });
  const workflowIds = [crypto.randomUUID(), crypto.randomUUID()].map(
    (id) => `reference-tick-${id}`,
  );
  await workflows.runUntil(
    activities.runUntil(async () => {
      for (const workflowId of workflowIds)
        await environment.client.workflow.execute("deliveryDispatchWorkflow", {
          workflowId,
          taskQueue: TASK_QUEUES.DELIVERY_WORKFLOWS,
        });
    }),
  );
  expect(calls).toEqual(["qualify", "references", "qualify", "references"]);
  await Worker.runReplayHistory(
    {
      workflowBundle: await workflowBundleFor(
        new URL("../delivery.ts", import.meta.url).pathname,
      ),
    },
    await environment.client.workflow.getHandle(workflowIds[1]!).fetchHistory(),
  );
}, 60_000);

test("a reconciliation error surfaces after the ordinary dispatch work", async () => {
  let dispatched = false;
  const { workflows, activities } = await createDeliveryWorkers(environment, {
    ...quietDispatchActivities(),
    qualifyDeliveryBuilds: () => Promise.resolve(),
    dispatchPendingDeliveries: () => {
      dispatched = true;
      return { submitted: 0 };
    },
    reconcileQualifiedReferences: () => {
      throw ApplicationFailure.nonRetryable("queue read failed");
    },
  });
  let failure: unknown;
  try {
    await workflows.runUntil(
      activities.runUntil(
        environment.client.workflow.execute("deliveryDispatchWorkflow", {
          workflowId: `reference-error-${crypto.randomUUID()}`,
          taskQueue: TASK_QUEUES.DELIVERY_WORKFLOWS,
        }),
      ),
    );
  } catch (error) {
    failure = error;
  }
  expect(dispatched).toBe(true);
  expect(failure).toBeDefined();
}, 60_000);
