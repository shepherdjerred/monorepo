import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { EntityState } from "@shepherdjerred/home-assistant";
import { ApplicationFailure } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import type { OutcomeRecord } from "#activities/outcome.ts";
import {
  CHRISTMAS_TREE_BRIGHT_PRESET,
  CHRISTMAS_TREE_LIGHT,
  CHRISTMAS_TREE_SCENES,
  CHRISTMAS_TREE_TRIGGER_SIGNAL,
  type ChristmasTreeScene,
  type ChristmasTreeTrigger,
} from "#shared/infra/christmas-tree.ts";
import { HA_ENTITY_NOT_FOUND_ERROR_TYPE } from "#shared/infra/ha-errors.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";
import { reconcileChristmasTree } from "./reconcile-christmas-tree.ts";

const TASK_QUEUE = TASK_QUEUES.HOME;
const WORKFLOW_TEST_TIMEOUT_MS = 30_000;

type ServiceCall = {
  domain: string;
  service: string;
  data: Record<string, unknown>;
};

type TreeScenario = {
  enabled: boolean;
  jerred: string;
  lightState: "on" | "off" | "unavailable" | "unknown" | "missing";
  sceneStates: Partial<Record<ChristmasTreeScene, string>>;
  serviceCalls: ServiceCall[];
  outcomes: OutcomeRecord[];
};

let testEnv: TestWorkflowEnvironment;

beforeAll(async () => {
  testEnv = await TestWorkflowEnvironment.createTimeSkipping();
}, 60_000);

afterAll(async () => {
  await testEnv.teardown();
});

function scenario(overrides: Partial<TreeScenario> = {}): TreeScenario {
  return {
    enabled: true,
    jerred: "home",
    lightState: "off",
    sceneStates: {},
    serviceCalls: [],
    outcomes: [],
    ...overrides,
  };
}

function entityState(entityId: string, state: string): EntityState {
  return { entity_id: entityId, state, attributes: {} };
}

function buildActivities(world: TreeScenario) {
  return {
    isChristmasTreeEnabled: async () => world.enabled,
    getEntityState: async (entityId: string): Promise<EntityState> => {
      if (entityId === "person.jerred") {
        return entityState(entityId, world.jerred);
      }
      if (entityId === CHRISTMAS_TREE_LIGHT) {
        if (world.lightState === "missing") {
          throw ApplicationFailure.nonRetryable(
            `Home Assistant has no entity ${entityId}`,
            HA_ENTITY_NOT_FOUND_ERROR_TYPE,
          );
        }
        return entityState(entityId, world.lightState);
      }
      const scene = CHRISTMAS_TREE_SCENES.find((entry) => entry === entityId);
      if (scene !== undefined) {
        return entityState(scene, world.sceneStates[scene] ?? "unknown");
      }
      throw new Error(`Unexpected entity ${entityId}`);
    },
    callService: async (
      domain: string,
      service: string,
      data: Record<string, unknown>,
    ) => {
      world.serviceCalls.push({ domain, service, data });
    },
    recordWorkflowOutcome: async (record: OutcomeRecord) => {
      world.outcomes.push(record);
    },
  };
}

async function runWithSignal(
  world: TreeScenario,
  trigger: ChristmasTreeTrigger,
  id: string,
): Promise<void> {
  const worker = await Worker.create({
    connection: testEnv.nativeConnection,
    taskQueue: TASK_QUEUE,
    workflowBundle: await workflowBundleFor(
      new URL("../index.ts", import.meta.url).pathname,
    ),
    activities: buildActivities(world),
  });
  await worker.runUntil(async () => {
    const handle = await testEnv.client.workflow.signalWithStart(
      reconcileChristmasTree,
      {
        taskQueue: TASK_QUEUE,
        workflowId: id,
        signal: CHRISTMAS_TREE_TRIGGER_SIGNAL,
        signalArgs: [trigger],
      },
    );
    await handle.result();
  });
}

describe("reconcileChristmasTree", () => {
  test(
    "restores the tree with a Hue dynamic scene or bright preset when turned off while home",
    async () => {
      const world = scenario({
        jerred: "home",
        lightState: "off",
        sceneStates: {
          "scene.christmas_tree_jolly": "2026-12-21T18:00:00Z",
          "scene.christmas_tree_nutcracker": "2026-12-21T16:00:00Z",
          "scene.christmas_tree_under_the_tree": "unknown",
        },
      });

      await runWithSignal(world, "light_off", "christmas-tree-light-off");

      expect(world.serviceCalls).toHaveLength(1);
      const call = world.serviceCalls[0];
      if (call?.domain === "hue") {
        expect(call.service).toBe("activate_scene");
        expect(call.data["dynamic"]).toBe(true);
        const chosenScene = call.data["entity_id"];
        expect(CHRISTMAS_TREE_SCENES).toContain(chosenScene);
        expect(chosenScene).not.toBe("scene.christmas_tree_jolly");
        expect(world.outcomes).toEqual([
          {
            workflow: "reconcileChristmasTree",
            outcome: "executed",
            reason: "turned-on-dynamic-scene",
          },
        ]);
      } else {
        expect(call).toEqual({
          domain: "light",
          service: "turn_on",
          data: {
            entity_id: CHRISTMAS_TREE_LIGHT,
            ...CHRISTMAS_TREE_BRIGHT_PRESET,
          },
        });
        expect(world.outcomes).toEqual([
          {
            workflow: "reconcileChristmasTree",
            outcome: "executed",
            reason: "turned-on-bright",
          },
        ]);
      }
    },
    WORKFLOW_TEST_TIMEOUT_MS,
  );

  test(
    "turns off the tree after presence debounce when confirmed away",
    async () => {
      const world = scenario({
        jerred: "not_home",
        lightState: "on",
      });

      await runWithSignal(world, "presence", "christmas-tree-away");

      expect(world.serviceCalls).toEqual([
        {
          domain: "light",
          service: "turn_off",
          data: { entity_id: CHRISTMAS_TREE_LIGHT },
        },
      ]);
      expect(world.outcomes).toEqual([
        {
          workflow: "reconcileChristmasTree",
          outcome: "executed",
          reason: "turned-off",
        },
      ]);
    },
    WORKFLOW_TEST_TIMEOUT_MS,
  );

  test(
    "does nothing when disabled by the feature flag",
    async () => {
      const world = scenario({
        enabled: false,
        jerred: "home",
        lightState: "off",
      });

      await runWithSignal(world, "light_off", "christmas-tree-disabled");

      expect(world.serviceCalls).toEqual([]);
      expect(world.outcomes).toEqual([
        {
          workflow: "reconcileChristmasTree",
          outcome: "skipped",
          reason: "disabled",
        },
      ]);
    },
    WORKFLOW_TEST_TIMEOUT_MS,
  );

  test(
    "skips cleanly when the light entity is missing in Home Assistant",
    async () => {
      const world = scenario({
        jerred: "home",
        lightState: "missing",
      });

      await runWithSignal(world, "sync", "christmas-tree-missing");

      expect(world.serviceCalls).toEqual([]);
      expect(world.outcomes).toEqual([
        {
          workflow: "reconcileChristmasTree",
          outcome: "skipped",
          reason: "light-unavailable",
        },
      ]);
    },
    WORKFLOW_TEST_TIMEOUT_MS,
  );
});
