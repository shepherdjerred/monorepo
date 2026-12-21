import { describe, expect, test } from "vitest";
import {
  CHRISTMAS_TREE_LIGHT_OFF_SETTLE_SECONDS,
  CHRISTMAS_TREE_SCENES,
} from "#shared/infra/christmas-tree.ts";
import { PRESENCE_COOLDOWN_SECONDS } from "#shared/infra/presence.ts";
import {
  desiredChristmasTreeCommand,
  pickNextChristmasTreeLook,
  settleDelaySecondsForTrigger,
} from "./christmas-tree-policy.ts";

describe("christmas-tree-policy", () => {
  test("uses a short settle delay for light_off and full cooldown for presence/sync", () => {
    expect(settleDelaySecondsForTrigger("light_off")).toBe(
      CHRISTMAS_TREE_LIGHT_OFF_SETTLE_SECONDS,
    );
    expect(settleDelaySecondsForTrigger("presence")).toBe(
      PRESENCE_COOLDOWN_SECONDS,
    );
    expect(settleDelaySecondsForTrigger("sync")).toBe(
      PRESENCE_COOLDOWN_SECONDS,
    );
  });

  test("shuffles across all dynamic scenes and bright when none have been activated yet", () => {
    const picked = [0, 0.3, 0.6, 0.9].map((value) =>
      pickNextChristmasTreeLook({}, value),
    );
    expect(picked).toEqual([
      { kind: "turn_on_dynamic_scene", scene: CHRISTMAS_TREE_SCENES[0] },
      { kind: "turn_on_dynamic_scene", scene: CHRISTMAS_TREE_SCENES[1] },
      { kind: "turn_on_dynamic_scene", scene: CHRISTMAS_TREE_SCENES[2] },
      { kind: "turn_on_bright" },
    ]);
  });

  test("excludes the most recently activated scene while keeping the other dynamic scenes and bright", () => {
    const sceneLastActivated = {
      "scene.christmas_tree_jolly": "2026-12-21T16:00:00Z",
      "scene.christmas_tree_nutcracker": "2026-12-21T18:00:00Z",
      "scene.christmas_tree_under_the_tree": "unknown",
    } as const;

    for (const randomValue of [0, 0.25, 0.49, 0.5, 0.75, 0.999]) {
      const look = pickNextChristmasTreeLook(sceneLastActivated, randomValue);
      expect(look).not.toEqual({
        kind: "turn_on_dynamic_scene",
        scene: "scene.christmas_tree_nutcracker",
      });
    }
    expect(pickNextChristmasTreeLook(sceneLastActivated, 0.1)).toEqual({
      kind: "turn_on_dynamic_scene",
      scene: "scene.christmas_tree_jolly",
    });
    expect(pickNextChristmasTreeLook(sceneLastActivated, 0.5)).toEqual({
      kind: "turn_on_dynamic_scene",
      scene: "scene.christmas_tree_under_the_tree",
    });
    expect(pickNextChristmasTreeLook(sceneLastActivated, 0.9)).toEqual({
      kind: "turn_on_bright",
    });
  });

  test("turns on with a shuffled dynamic scene or bright when occupied and off", () => {
    expect(
      desiredChristmasTreeCommand({
        occupied: true,
        everyoneConfirmedAway: false,
        lightState: "off",
        sceneLastActivated: {
          "scene.christmas_tree_jolly": "2026-12-21T18:00:00Z",
        },
        randomValue: 0,
      }),
    ).toEqual({
      kind: "turn_on_dynamic_scene",
      scene: "scene.christmas_tree_nutcracker",
    });

    expect(
      desiredChristmasTreeCommand({
        occupied: true,
        everyoneConfirmedAway: false,
        lightState: "off",
        sceneLastActivated: {
          "scene.christmas_tree_jolly": "2026-12-21T18:00:00Z",
        },
        randomValue: 0.95,
      }),
    ).toEqual({ kind: "turn_on_bright" });
  });

  test("is a noop when occupied and already on", () => {
    expect(
      desiredChristmasTreeCommand({
        occupied: true,
        everyoneConfirmedAway: false,
        lightState: "on",
        sceneLastActivated: {},
        randomValue: 0.5,
      }),
    ).toEqual({ kind: "noop", reason: "already-on" });
  });

  test("turns off when confirmed away and currently on", () => {
    expect(
      desiredChristmasTreeCommand({
        occupied: false,
        everyoneConfirmedAway: true,
        lightState: "on",
        sceneLastActivated: {},
        randomValue: 0.5,
      }),
    ).toEqual({ kind: "turn_off" });
  });

  test("does not turn off when away state is uncertain or light is already off", () => {
    expect(
      desiredChristmasTreeCommand({
        occupied: false,
        everyoneConfirmedAway: false,
        lightState: "on",
        sceneLastActivated: {},
        randomValue: 0.5,
      }),
    ).toEqual({ kind: "noop", reason: "away-noop" });

    expect(
      desiredChristmasTreeCommand({
        occupied: false,
        everyoneConfirmedAway: true,
        lightState: "off",
        sceneLastActivated: {},
        randomValue: 0.5,
      }),
    ).toEqual({ kind: "noop", reason: "away-noop" });
  });

  test("does nothing when the light is unavailable or unknown", () => {
    for (const lightState of ["unavailable", "unknown"]) {
      expect(
        desiredChristmasTreeCommand({
          occupied: true,
          everyoneConfirmedAway: false,
          lightState,
          sceneLastActivated: {},
          randomValue: 0.5,
        }),
      ).toEqual({ kind: "noop", reason: "light-unavailable" });
    }
  });
});
