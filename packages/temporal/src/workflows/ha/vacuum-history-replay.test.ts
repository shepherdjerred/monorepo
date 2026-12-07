import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import type { EntityState } from "@shepherdjerred/home-assistant";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

let environment: TestWorkflowEnvironment;
beforeAll(async () => {
  environment = await TestWorkflowEnvironment.createTimeSkipping();
}, 60_000);
afterAll(async () => {
  await environment.teardown();
});

function createVacuumReplayActivities(
  states: Map<string, string>,
  onEvidence?: (entityId: string) => Promise<{
    started: boolean;
    commandedReturn: boolean;
    currentState: string;
  }>,
) {
  const entity = (entityId: string): EntityState => ({
    entity_id: entityId,
    state: entityId.startsWith("person.")
      ? "not_home"
      : (states.get(entityId) ?? "docked"),
    attributes: {},
  });
  return {
    getEntityState: (entityId: string) => Promise.resolve(entity(entityId)),
    getEntitiesInDomain: () => Promise.resolve([entity("light.kitchen")]),
    callService: (
      domain: string,
      service: string,
      data: Record<string, unknown>,
    ) => {
      const entityId = data["entity_id"];
      if (typeof entityId !== "string") {
        throw new TypeError("Missing fixture entity_id");
      }
      if (domain === "vacuum" && service === "start") {
        states.set(entityId, "cleaning");
      } else if (domain === "light" && service === "turn_off") {
        states.set(entityId, "off");
      } else {
        throw new Error(`Unexpected fixture service ${domain}.${service}`);
      }
      return Promise.resolve();
    },
    ...(onEvidence === undefined ? {} : { getVacuumStartEvidence: onEvidence }),
    sendNotification: () => Promise.resolve(),
    recordWorkflowOutcome: () => Promise.resolve(),
  };
}

test.each(["runVacuumIfNotHome", "leavingHome"])(
  "replays %s's pre-history commands without scheduling new evidence reads",
  async (workflowType) => {
    const states = new Map<string, string>();
    const worker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue: TASK_QUEUES.HOME,
      workflowBundle: await workflowBundleFor(
        new URL("../replay-fixtures/vacuum-before-history.ts", import.meta.url)
          .pathname,
      ),
      activities: createVacuumReplayActivities(states),
    });
    const workflowId = `vacuum-history-replay-${workflowType}-${randomUUID()}`;
    await worker.runUntil(
      environment.client.workflow.execute(workflowType, {
        taskQueue: TASK_QUEUES.HOME,
        workflowId,
      }),
    );
    const history = await environment.client.workflow
      .getHandle(workflowId)
      .fetchHistory();
    expect(
      history.events?.some(
        (event) =>
          event.activityTaskScheduledEventAttributes?.activityType?.name ===
          "getVacuumStartEvidence",
      ),
    ).toBe(false);
    await Worker.runReplayHistory(
      {
        workflowBundle: await workflowBundleFor(
          new URL("../index.ts", import.meta.url).pathname,
        ),
      },
      history,
    );
  },
  60_000,
);

test.each(["runVacuumIfNotHome", "leavingHome"])(
  "replays %s's concurrent vacuum-start-history-v1 commands and serializes new executions",
  async (workflowType) => {
    const states = new Map<string, string>();
    let inFlight = 0;
    let maxInFlight = 0;
    const activities = createVacuumReplayActivities(
      states,
      async (entityId: string) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 15));
        inFlight -= 1;
        return {
          started: true,
          commandedReturn: false,
          currentState: states.get(entityId) ?? "cleaning",
        };
      },
    );
    const concurrentWorker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue: TASK_QUEUES.HOME,
      workflowBundle: await workflowBundleFor(
        new URL(
          "../replay-fixtures/vacuum-concurrent-history.ts",
          import.meta.url,
        ).pathname,
      ),
      activities,
    });
    const concurrentId = `vacuum-concurrent-history-${workflowType}-${randomUUID()}`;
    await concurrentWorker.runUntil(
      environment.client.workflow.execute(workflowType, {
        taskQueue: TASK_QUEUES.HOME,
        workflowId: concurrentId,
      }),
    );
    expect(maxInFlight).toBeGreaterThan(1);
    const concurrentHistory = await environment.client.workflow
      .getHandle(concurrentId)
      .fetchHistory();
    await Worker.runReplayHistory(
      {
        workflowBundle: await workflowBundleFor(
          new URL("../index.ts", import.meta.url).pathname,
        ),
      },
      concurrentHistory,
    );

    states.clear();
    inFlight = 0;
    maxInFlight = 0;
    const currentWorker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue: TASK_QUEUES.HOME,
      workflowBundle: await workflowBundleFor(
        new URL("../index.ts", import.meta.url).pathname,
      ),
      activities,
    });
    const serializedId = `vacuum-serialized-history-${workflowType}-${randomUUID()}`;
    await currentWorker.runUntil(
      environment.client.workflow.execute(workflowType, {
        taskQueue: TASK_QUEUES.HOME,
        workflowId: serializedId,
      }),
    );
    expect(maxInFlight).toBe(1);
  },
  60_000,
);
