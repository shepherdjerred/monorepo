import { describe, expect, test, vi } from "vitest";
import type { Client } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import type { PetCareSensorUpdate } from "#shared/infra/pet-care.ts";
import {
  handleIosAction,
  handleStateChanged,
  syncPetCareStates,
} from "./triggers.ts";
import {
  signalChristmasTreeReconciler,
  signalClimateReconciler,
  syncRoborockStates,
} from "./ha-signals.ts";
import {
  CHRISTMAS_TREE_LIGHT,
  CHRISTMAS_TREE_TRIGGER_SIGNAL,
  RECONCILE_CHRISTMAS_TREE_WORKFLOW_ID,
  type ChristmasTreeTrigger,
} from "#shared/infra/christmas-tree.ts";

type WorkflowStart = (
  workflowType: string,
  options: { taskQueue: string; workflowId: string },
) => Promise<unknown>;

type WorkflowSignalWithStart = (
  workflowType: string,
  options: {
    workflowId: string;
    signal: string;
    signalArgs: [PetCareSensorUpdate] | [ChristmasTreeTrigger] | [];
    taskQueue?: string;
    workflowExecutionTimeout?: string;
    workflowIdReusePolicy?: unknown;
  },
) => Promise<unknown>;

function fakeClient(start: WorkflowStart): Client {
  const client = Object.create(null);
  client.workflow = { start };
  return client;
}

function fakeSignalClient(signalWithStart: WorkflowSignalWithStart): Client {
  const client = Object.create(null);
  client.workflow = { signalWithStart };
  return client;
}

function fakeStartAndSignalClient(
  start: WorkflowStart,
  signalWithStart: WorkflowSignalWithStart,
): Client {
  const client = Object.create(null);
  client.workflow = { start, signalWithStart };
  return client;
}

describe("Home Assistant event routing", () => {
  test("starts iOS good-night actions on the home queue", async () => {
    const start = vi.fn<WorkflowStart>(() => Promise.resolve());
    await handleIosAction(fakeClient(start))({
      data: { actionID: "A91A15AA-479E-416C-8F51-BD983A999266" },
    });

    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0]?.[0]).toBe("goodNight");
    expect(start.mock.calls[0]?.[1]).toMatchObject({
      taskQueue: TASK_QUEUES.WORKFLOWS,
    });
  });

  test("routes pet-care sensor changes to the durable singleton workflow", async () => {
    const signalWithStart = vi.fn<WorkflowSignalWithStart>(() =>
      Promise.resolve(),
    );
    const client = fakeSignalClient(signalWithStart);
    const rest = Object.create(null);

    await handleStateChanged(
      client,
      rest,
    )({
      data: {
        entity_id: "binary_sensor.petlibro_fountain_water_low",
        old_state: { state: "off" },
        new_state: {
          state: "on",
          last_changed: "2026-10-03T12:00:00.000Z",
          last_updated: "2026-10-03T12:00:00.000Z",
          attributes: { problem_detail: "Water below 650 mL" },
        },
      },
    });

    expect(signalWithStart).toHaveBeenCalledTimes(1);
    expect(signalWithStart.mock.calls[0]?.[0]).toBe("petCareAlerts");
    expect(signalWithStart.mock.calls[0]?.[1]).toMatchObject({
      workflowId: "pet-care-alerts",
      signal: "petCareSensorChanged",
      signalArgs: [
        expect.objectContaining({
          entityId: "binary_sensor.petlibro_fountain_water_low",
          state: "on",
          detail: "Water below 650 mL",
          changedAtMs: Date.parse("2026-10-03T12:00:00.000Z"),
        }),
      ],
    });
  });

  test("reconciles all pet-care sensors from HA state on bridge startup", async () => {
    const signalWithStart = vi.fn<WorkflowSignalWithStart>(() =>
      Promise.resolve(),
    );
    const client = fakeSignalClient(signalWithStart);
    const rest = Object.create(null);
    rest.getStates = () =>
      Promise.resolve([
        {
          entity_id: "binary_sensor.litter_robot_problem",
          state: "on",
          attributes: { problem_detail: "Litter robot error" },
          last_changed: "2026-10-03T12:00:00.000Z",
          last_updated: "2026-10-03T12:00:00.000Z",
        },
      ]);

    await syncPetCareStates(client, rest);

    expect(signalWithStart).toHaveBeenCalledTimes(6);
    expect(
      signalWithStart.mock.calls.some(([, options]) => {
        const arg = options.signalArgs[0];
        return (
          typeof arg === "object" &&
          arg.state === "unavailable" &&
          arg.entityId === "binary_sensor.litter_robot_stalled"
        );
      }),
    ).toBe(true);
  });

  test("signals reconcileRoborock only on transitions into unavailable", async () => {
    const signalWithStart = vi.fn<WorkflowSignalWithStart>(() =>
      Promise.resolve(),
    );
    const handler = handleStateChanged(
      fakeSignalClient(signalWithStart),
      Object.create(null),
    );

    await handler({
      data: {
        entity_id: "vacuum.2nd_floor",
        old_state: { state: "docked" },
        new_state: { state: "cleaning" },
      },
    });
    await handler({
      data: {
        entity_id: "vacuum.2nd_floor",
        old_state: { state: "unavailable" },
        new_state: { state: "unavailable", attributes: { battery_level: 95 } },
      },
    });
    await handler({
      data: {
        entity_id: "vacuum.2nd_floor",
        old_state: { state: "unavailable" },
        new_state: { state: "docked" },
      },
    });
    expect(signalWithStart).not.toHaveBeenCalled();

    await handler({
      data: {
        entity_id: "vacuum.2nd_floor",
        old_state: { state: "docked" },
        new_state: { state: "unavailable" },
      },
    });

    expect(signalWithStart).toHaveBeenCalledTimes(1);
    expect(signalWithStart.mock.calls[0]?.[0]).toBe("reconcileRoborock");
    expect(signalWithStart.mock.calls[0]?.[1]).toMatchObject({
      taskQueue: TASK_QUEUES.WORKFLOWS,
      workflowId: "reconcile-roborock",
      workflowExecutionTimeout: "60 minutes",
      signal: "roborockUnavailable",
      signalArgs: [],
    });
  });

  test("reconciles unavailable Roborock vacuums once on bridge startup or reconnect", async () => {
    const signalWithStart = vi.fn<WorkflowSignalWithStart>(() =>
      Promise.resolve(),
    );
    const client = fakeSignalClient(signalWithStart);
    const rest = Object.create(null);

    rest.getStates = () =>
      Promise.resolve([
        { entity_id: "vacuum.1st_floor", state: "docked" },
        { entity_id: "vacuum.2nd_floor", state: "cleaning" },
        { entity_id: "vacuum.3rd_floor", state: "returning" },
      ]);
    await syncRoborockStates(client, rest);
    expect(signalWithStart).not.toHaveBeenCalled();

    rest.getStates = () =>
      Promise.resolve([
        { entity_id: "vacuum.1st_floor", state: "unavailable" },
        { entity_id: "vacuum.2nd_floor", state: "unavailable" },
        { entity_id: "vacuum.3rd_floor", state: "unavailable" },
      ]);
    await syncRoborockStates(client, rest);
    expect(signalWithStart).toHaveBeenCalledTimes(1);
    expect(signalWithStart.mock.calls[0]?.[0]).toBe("reconcileRoborock");
  });

  test("signals the climate reconciler on startup and on a person transition", async () => {
    const signalWithStart = vi.fn<WorkflowSignalWithStart>(() =>
      Promise.resolve(),
    );
    const start = vi.fn<WorkflowStart>(() => Promise.resolve());
    const client = fakeStartAndSignalClient(start, signalWithStart);

    await signalClimateReconciler(client);
    expect(signalWithStart).toHaveBeenCalledTimes(1);
    expect(signalWithStart.mock.calls[0]?.[0]).toBe("reconcileClimate");
    expect(signalWithStart.mock.calls[0]?.[1]).toMatchObject({
      taskQueue: TASK_QUEUES.WORKFLOWS,
      workflowId: "reconcile-climate",
      workflowExecutionTimeout: "10 minutes",
      signal: "presenceChanged",
      signalArgs: [],
    });

    const rest = Object.create(null);
    rest.getState = (entityId: string) =>
      Promise.resolve({ entity_id: entityId, state: "not_home" });
    await handleStateChanged(
      client,
      rest,
    )({
      data: {
        entity_id: "person.jerred",
        old_state: { state: "not_home" },
        new_state: { state: "home" },
      },
    });

    const workflowTypes = signalWithStart.mock.calls.map((call) => call[0]);
    expect(workflowTypes).toEqual([
      "reconcileClimate",
      "reconcileLock",
      "reconcileClimate",
      "reconcileChristmasTree",
    ]);

    const signalsAfterJerred = signalWithStart.mock.calls.length;
    const startsAfterJerred = start.mock.calls.length;
    await handleStateChanged(
      client,
      rest,
    )({
      data: {
        entity_id: "person.shuxin",
        old_state: { state: "home" },
        new_state: { state: "not_home" },
      },
    });
    expect(signalWithStart).toHaveBeenCalledTimes(signalsAfterJerred);
    expect(start).toHaveBeenCalledTimes(startsAfterJerred);
  });
});

describe("Christmas tree event routing", () => {
  test("signals reconcileChristmasTree on startup and when the tree light turns off", async () => {
    const signalWithStart = vi.fn<WorkflowSignalWithStart>(() =>
      Promise.resolve(),
    );
    const client = fakeSignalClient(signalWithStart);

    await signalChristmasTreeReconciler(client);
    expect(signalWithStart).toHaveBeenCalledTimes(1);
    expect(signalWithStart.mock.calls[0]?.[0]).toBe("reconcileChristmasTree");
    expect(signalWithStart.mock.calls[0]?.[1]).toMatchObject({
      taskQueue: TASK_QUEUES.WORKFLOWS,
      workflowId: RECONCILE_CHRISTMAS_TREE_WORKFLOW_ID,
      workflowExecutionTimeout: "10 minutes",
      signal: CHRISTMAS_TREE_TRIGGER_SIGNAL,
      signalArgs: ["sync"],
    });

    const handler = handleStateChanged(client, Object.create(null));
    await handler({
      data: {
        entity_id: CHRISTMAS_TREE_LIGHT,
        old_state: { state: "off" },
        new_state: { state: "on" },
      },
    });
    await handler({
      data: {
        entity_id: CHRISTMAS_TREE_LIGHT,
        old_state: { state: "unavailable" },
        new_state: { state: "off" },
      },
    });
    expect(signalWithStart).toHaveBeenCalledTimes(1);

    await handler({
      data: {
        entity_id: CHRISTMAS_TREE_LIGHT,
        old_state: { state: "on" },
        new_state: { state: "off" },
      },
    });
    expect(signalWithStart).toHaveBeenCalledTimes(2);
    expect(signalWithStart.mock.calls[1]?.[0]).toBe("reconcileChristmasTree");
    expect(signalWithStart.mock.calls[1]?.[1]).toMatchObject({
      taskQueue: TASK_QUEUES.WORKFLOWS,
      workflowId: RECONCILE_CHRISTMAS_TREE_WORKFLOW_ID,
      signal: CHRISTMAS_TREE_TRIGGER_SIGNAL,
      signalArgs: ["light_off"],
    });
  });
});
