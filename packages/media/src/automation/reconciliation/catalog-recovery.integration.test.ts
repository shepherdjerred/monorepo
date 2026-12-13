import { test, expect } from "vitest";
import { automationTestHarness } from "#testing/automation.ts";
import { createOutboxActivities, queueOperation } from "#automation/store.ts";
import { createSweepActivities } from "#automation/sweeps.ts";
import { PERSONAL_MOVIE_DUE_CURSOR } from "./personal-movie-due.ts";
import {
  CATALOG_RECOVERY_CURSOR,
  catalogRefreshAvailableAt,
} from "./catalog-recovery.ts";

const harness = automationTestHarness();

test("periodic catalog dispatch spreads reads over outbox ticks without losing a period", () => {
  const start = Date.now();
  const offsets = Array.from({ length: 84 }, (_, i) =>
    Math.floor(
      (catalogRefreshAvailableAt(String(i)).getTime() - start) / 60_000,
    ),
  );
  expect(new Set(offsets).size).toBeGreaterThan(10);
  expect(Math.max(...offsets)).toBeLessThan(15);
  expect(Math.min(...offsets)).toBeGreaterThanOrEqual(0);
});

test("the due sweep settles only dispatched terminal catalog failures and preserves checkpoints without alerting", async () => {
  const db = harness.database();
  const context = harness.context();
  const statuses = [
    "RUNNING",
    "FAILED",
    "TIMED_OUT",
    "CANCELLED",
    "TERMINATED",
    null,
    "UNKNOWN",
    "PAUSED",
    "CONTINUED_AS_NEW",
    "UNSPECIFIED",
  ] as const;
  const operations: string[] = [];
  const checkpoint = { catalog: { season: 3, offset: 25 } };
  for (let i = 0; i <= statuses.length; i++) {
    const mediaId = crypto.randomUUID();
    const id = await queueOperation(db, {
      kind: "refresh_catalog",
      targetId: mediaId,
      key: crypto.randomUUID(),
      payload: { mediaId, cursor: null },
    });
    operations.push(id);
    await db.operation.update({ where: { id }, data: { result: checkpoint } });
    if (i !== statuses.length)
      await db.outboxCommand.update({
        where: { operationId: id },
        data: { dispatchedAt: new Date() },
      });
  }
  const sweep = createSweepActivities({
    ...context,
    describeWorkflow: (id) => {
      const status =
        statuses[
          operations.findIndex(
            (operation) => id === `media-operation-${operation}`,
          )
        ];
      if (status === undefined)
        throw new Error("Undispatched operation inspected");
      return Promise.resolve(
        status === null ? null : { status, runId: "test-run" },
      );
    },
  });
  const input = { kind: "due" as const, sweepId: crypto.randomUUID() };
  const next = await sweep.sweepMediaWork({
    ...input,
    cursor: `${PERSONAL_MOVIE_DUE_CURSOR}start`,
  });
  expect(next.nextCursor).toMatch(CATALOG_RECOVERY_CURSOR);
  const tail = await sweep.sweepMediaWork({
    ...input,
    cursor: next.nextCursor,
  });
  expect(tail.nextCursor).toBeNull();
  for (const [index, id] of operations.entries()) {
    const row = await db.operation.findUniqueOrThrow({ where: { id } });
    if (index >= 1 && index <= 4) {
      expect(row).toMatchObject({
        status: "failed",
        result: {
          ...checkpoint,
          reason: "catalog_workflow_failed",
          terminalStatus: statuses[index],
          runId: "test-run",
        },
      });
    } else expect(row).toMatchObject({ status: "queued", result: checkpoint });
  }
  const outbox = createOutboxActivities(db, context.startWorkflow);
  const [id] = operations;
  if (id === undefined) throw new Error("Missing operation");
  await outbox.finishMediaOperation({
    operationId: id,
    status: "failed",
    reason: "catalog_unavailable",
  });
  expect(await db.operation.findUniqueOrThrow({ where: { id } })).toMatchObject(
    {
      status: "failed",
      result: { ...checkpoint, reason: "catalog_unavailable" },
    },
  );
  expect(
    await db.operation.count({ where: { kind: "deliver_notification" } }),
  ).toBe(0);
});
