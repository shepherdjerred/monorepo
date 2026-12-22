import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ApplicationFailure } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import type { EntityState } from "@shepherdjerred/home-assistant";
import { HA_OPTIONAL_MEDIA_PLAYER_ERROR_TYPE } from "#shared/infra/ha-errors.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";
import { selectMediaPlayersToPause } from "./leaving-home.ts";

const PLAYING_MEDIA_PLAYERS: readonly EntityState[] = [
  {
    entity_id: "media_player.living_room",
    state: "playing",
    attributes: { group_members: ["media_player.living_room"] },
  },
  {
    entity_id: "media_player.bedroom",
    state: "playing",
    attributes: {
      group_members: ["media_player.bedroom", "media_player.master_bathroom"],
    },
  },
  {
    entity_id: "media_player.master_bathroom",
    state: "playing",
    attributes: {
      group_members: ["media_player.bedroom", "media_player.master_bathroom"],
    },
  },
  {
    entity_id: "media_player.rooftop",
    state: "unavailable",
    attributes: {},
  },
];

let environment: TestWorkflowEnvironment;
beforeAll(async () => {
  environment = await TestWorkflowEnvironment.createTimeSkipping();
}, 60_000);
afterAll(async () => {
  await environment.teardown();
});

describe("selectMediaPlayersToPause", () => {
  test("selects only playing entities and deduplicates Sonos group followers", () => {
    const players: EntityState[] = [
      ...PLAYING_MEDIA_PLAYERS,
      {
        entity_id: "media_player.guest_bathroom",
        state: "paused",
        attributes: { group_members: ["media_player.guest_bathroom"] },
      },
      {
        entity_id: "media_player.living_room_television",
        state: "playing",
        attributes: {},
      },
    ];

    expect(selectMediaPlayersToPause(players)).toEqual([
      "media_player.living_room",
      "media_player.bedroom",
      "media_player.living_room_television",
    ]);
  });
});

describe("leavingHome", () => {
  test("pauses playing media players and continues if one speaker goes unavailable", async () => {
    const paused: string[] = [];
    const calls: string[] = [];
    const states = new Map<string, string>([
      ["person.jerred", "not_home"],
      ["light.kitchen", "on"],
      ["vacuum.1st_floor", "docked"],
      ["vacuum.2nd_floor", "docked"],
      ["vacuum.3rd_floor", "docked"],
    ]);

    const worker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue: TASK_QUEUES.HOME,
      workflowBundle: await workflowBundleFor(
        new URL("../index.ts", import.meta.url).pathname,
      ),
      activities: {
        getEntityState: (entityId: string): Promise<EntityState> =>
          Promise.resolve({
            entity_id: entityId,
            state: states.get(entityId) ?? "off",
            attributes: {},
          }),
        getEntitiesInDomain: (domain: string): Promise<EntityState[]> => {
          if (domain === "media_player") {
            return Promise.resolve([...PLAYING_MEDIA_PLAYERS]);
          }
          if (domain === "light") {
            return Promise.resolve([
              { entity_id: "light.kitchen", state: "on", attributes: {} },
            ]);
          }
          return Promise.resolve([]);
        },
        callOptionalMediaPlayerService: (
          service: string,
          data: Record<string, unknown>,
        ): Promise<void> => {
          const entityId = String(data["entity_id"]);
          calls.push(`media_player.${service}:${entityId}`);
          if (entityId === "media_player.bedroom") {
            throw ApplicationFailure.nonRetryable(
              "bedroom offline",
              HA_OPTIONAL_MEDIA_PLAYER_ERROR_TYPE,
            );
          }
          paused.push(entityId);
          return Promise.resolve();
        },
        callService: (
          domain: string,
          service: string,
          data: Record<string, unknown>,
        ): Promise<void> => {
          const entityId = String(data["entity_id"]);
          calls.push(`${domain}.${service}:${entityId}`);
          if (domain === "light" && service === "turn_off") {
            states.set(entityId, "off");
          } else if (domain === "vacuum" && service === "start") {
            states.set(entityId, "cleaning");
          }
          return Promise.resolve();
        },
        getVacuumStartEvidence: (entityId: string) =>
          Promise.resolve({
            started: true,
            commandedReturn: false,
            currentState: states.get(entityId) ?? "cleaning",
          }),
        sendNotification: () => Promise.resolve(),
        recordWorkflowOutcome: () => Promise.resolve(),
      },
    });

    await worker.runUntil(
      environment.client.workflow.execute("leavingHome", {
        taskQueue: TASK_QUEUES.HOME,
        workflowId: `leaving-home-pause-media-${randomUUID()}`,
      }),
    );

    expect(paused).toEqual(["media_player.living_room"]);
    expect(calls).toContain(
      "media_player.media_pause:media_player.living_room",
    );
    expect(calls).toContain("media_player.media_pause:media_player.bedroom");
    expect(calls).not.toContain(
      "media_player.media_pause:media_player.master_bathroom",
    );
    expect(calls).toContain("light.turn_off:light.kitchen");
    expect(calls).toContain("vacuum.start:vacuum.1st_floor");
  }, 60_000);
});
