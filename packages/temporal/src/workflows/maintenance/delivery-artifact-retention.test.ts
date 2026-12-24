import { WorkflowFailedError } from "@temporalio/client";
import { ApplicationFailure } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  deleteRetentionBatch,
  planRetention,
} from "#activities/maintenance/delivery-artifact-retention/core.ts";
import {
  archiveKey,
  FakeRetention,
  retentionPolicy,
} from "#activities/maintenance/delivery-artifact-retention/test-fixtures.ts";
import type {
  ArtifactRetentionReport,
  ListedArchive,
} from "#shared/delivery-artifact-retention/types.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

const workflowsPath = new URL("../index.ts", import.meta.url).pathname;
let environment: TestWorkflowEnvironment | undefined;

async function run(
  fake: FakeRetention,
  options: { dryRun?: boolean; loseBatch?: number } = {},
) {
  if (environment === undefined) throw new Error("environment missing");
  const published: ArtifactRetentionReport[] = [];
  let batches = 0;
  const workflowBundle = await workflowBundleFor(workflowsPath);
  const workflowWorker = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue: TASK_QUEUES.WORKFLOWS,
    workflowBundle,
  });
  const activityWorker = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue: TASK_QUEUES.INFRA,
    activities: {
      planDeliveryArtifactRetention: ({ dryRun }: { dryRun: boolean }) =>
        planRetention(dryRun, fake.dependencies()),
      deleteDeliveryArtifactBatch: async (batch: ListedArchive[]) => {
        batches += 1;
        const result = await deleteRetentionBatch(batch, fake.dependencies());
        // Deleted, but the answer never arrives.
        if (batches === options.loseBatch)
          throw ApplicationFailure.create({ message: "connection lost" });
        return result;
      },
      publishDeliveryArtifactRetentionReport: (
        report: ArtifactRetentionReport,
      ) => {
        published.push(report);
      },
    },
  });
  const workflowId = `delivery-artifact-retention-${crypto.randomUUID()}`;
  const { client } = environment;
  const outcome = await activityWorker.runUntil(
    workflowWorker.runUntil(async () => {
      try {
        await client.workflow.execute("runDeliveryArtifactRetention", {
          workflowId,
          taskQueue: TASK_QUEUES.WORKFLOWS,
          args:
            options.dryRun === undefined ? [] : [{ dryRun: options.dryRun }],
        });
        return "completed";
      } catch (error: unknown) {
        if (!(error instanceof WorkflowFailedError)) throw error;
        return "failed";
      }
    }),
  );
  const handle = client.workflow.getHandle(workflowId);
  await Worker.runReplayHistory(
    { workflowBundle },
    await handle.fetchHistory(),
  );
  const { startTime, closeTime } = await handle.describe();
  expect(published).toHaveLength(1);
  return {
    outcome,
    report: published[0],
    batches,
    elapsedMs: (closeTime?.getTime() ?? 0) - startTime.getTime(),
  };
}

describe("runDeliveryArtifactRetention", () => {
  beforeAll(async () => {
    environment = await TestWorkflowEnvironment.createTimeSkipping();
  }, 60_000);
  afterAll(async () => {
    await environment?.teardown();
  });

  test("report mode lists candidates and bytes and deletes nothing", async () => {
    const fake = new FakeRetention(60);
    fake.policy = retentionPolicy({ mode: "report" });
    const { outcome, report, batches } = await run(fake);
    expect(outcome).toBe("completed");
    expect(batches).toBe(0);
    expect(fake.objects.size).toBe(60);
    expect(report).toMatchObject({
      mode: "report",
      candidates: { objects: 60, bytes: 600 },
      selected: { objects: 60, bytes: 600 },
      deleted: { objects: 0, bytes: 0 },
    });
  }, 60_000);

  test("dryRun deletes nothing even when the flag says delete", async () => {
    const fake = new FakeRetention(3);
    const { report, batches } = await run(fake, { dryRun: true });
    expect(batches).toBe(0);
    expect(report).toMatchObject({ mode: "report", dryRun: true });
  }, 60_000);

  test("delete mode deletes in re-checked batches, up to the cap", async () => {
    const fake = new FakeRetention(60);
    fake.policy = retentionPolicy({ maxDeletes: 55 });
    fake.retained.add(archiveKey(1));
    const { outcome, report, batches, elapsedMs } = await run(fake);
    expect(outcome).toBe("completed");
    expect(batches).toBe(3);
    // The inventory and then one recheck per batch, a request's length apart.
    expect(fake.requests).toHaveLength(4);
    expect(elapsedMs).toBeGreaterThanOrEqual(60_000);
    expect([...fake.objects.keys()]).toEqual(
      [1, 57, 58, 59, 60].map((n) => archiveKey(n)),
    );
    expect(report).toMatchObject({ deleted: { objects: 55, bytes: 550 } });
  }, 60_000);

  test("a new reference stops the run without failing it", async () => {
    const fake = new FakeRetention(60);
    let checks = 0;
    fake.beforeRecheck = () => {
      checks += 1;
      if (checks === 2) fake.retained.add(archiveKey(30));
    };
    const { outcome, report } = await run(fake);
    expect(outcome).toBe("completed");
    expect(fake.deleteCalls).toHaveLength(25);
    expect(report).toMatchObject({
      deleted: { objects: 25 },
      stopReason: `Delivery now retains ${archiveKey(30)}`,
    });
  }, 60_000);

  test("a blocked inventory deletes nothing and fails after reporting", async () => {
    const fake = new FakeRetention(3);
    fake.blocked = ["Referenced archive is missing from the listing (1): x"];
    const { outcome, report, batches } = await run(fake);
    expect(outcome).toBe("failed");
    expect(batches).toBe(0);
    expect(report?.failure).toContain("missing from the listing");
  }, 60_000);

  test("a lost delete answer is never retried and ends the run", async () => {
    const fake = new FakeRetention(60);
    const { outcome, report, batches } = await run(fake, { loseBatch: 1 });
    expect(outcome).toBe("failed");
    expect(batches).toBe(1);
    expect(fake.deleteCalls).toHaveLength(25);
    expect(report?.failure).toContain("connection lost");
  }, 60_000);
});
