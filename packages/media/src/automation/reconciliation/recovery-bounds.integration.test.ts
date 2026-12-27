import { expect, test } from "vitest";
import { automationTestHarness } from "#testing/automation.ts";
import { createAcquisitionActivities } from "#automation/acquisition.ts";
import { sweepDownloads } from "./downloads.ts";

const harness = automationTestHarness();

async function sweepWithTerminalRun(
  ctx: ReturnType<typeof harness.context>,
  coordinatorId: string,
  attemptId: string,
  round: number,
) {
  ctx.describeWorkflow = (workflowId) => {
    if (workflowId === `media-operation-${coordinatorId}`)
      return Promise.resolve({
        status: "FAILED",
        runId: `root-${String(round)}`,
      });
    if (workflowId === `media-acquire-${attemptId}`)
      return Promise.resolve({
        status: "FAILED",
        runId: `child-${String(round)}`,
      });
    return Promise.resolve({ status: "RUNNING", runId: "other" });
  };
  let next: string | null = null;
  do {
    ({ nextCursor: next } = await sweepDownloads(ctx, next));
  } while (next !== null);
}

test("repeatedly failing acquisition recovery stops after 3 attempts instead of looping forever", async () => {
  const f = await harness.fixture();
  const db = harness.database();
  const ctx = harness.context();
  const activities = createAcquisitionActivities(ctx);
  const { attemptId } = await activities.reconcileMediaIntent(f.input);
  if (attemptId === null) throw new Error("Expected reserved acquisition");

  let coordinatorId = f.input.operationId;
  for (let round = 1; round <= 3; round++) {
    await sweepWithTerminalRun(ctx, coordinatorId, attemptId, round);
    const recoveries = await db.operation.findMany({
      where: { idempotencyKey: { startsWith: `recover:${attemptId}:` } },
      orderBy: { createdAt: "asc" },
    });
    expect(recoveries).toHaveLength(round);
    const latest = recoveries.at(-1);
    if (latest === undefined) throw new Error("Missing recovery operation");
    const adopted = await activities.reconcileMediaIntent({
      ...f.input,
      operationId: latest.id,
    });
    expect(adopted).toMatchObject({ status: "acquire", attemptId });
    coordinatorId = latest.id;
  }

  const eventsBefore = await db.applicationEvent.count({
    where: { kind: "acquisition_coordinator_terminal" },
  });
  await sweepWithTerminalRun(ctx, coordinatorId, attemptId, 4);
  await sweepWithTerminalRun(ctx, coordinatorId, attemptId, 5);

  expect(
    await db.operation.count({
      where: { idempotencyKey: { startsWith: `recover:${attemptId}:` } },
    }),
  ).toBe(3);
  expect(
    await db.applicationEvent.count({
      where: { kind: "acquisition_coordinator_terminal" },
    }),
  ).toBe(eventsBefore);
  expect(
    await db.operation.findUniqueOrThrow({ where: { id: coordinatorId } }),
  ).toMatchObject({
    status: "reconciling",
    result: { reason: "recovery_exhausted" },
  });
});
