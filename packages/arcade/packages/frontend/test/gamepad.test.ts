import { describe, expect, it } from "vitest";
import type { GameId } from "@arcade/common/catalog.ts";
import type { GamepadSnapshot } from "#src/input/gamepad.ts";
import {
  controllerState,
  defaultPad,
  isNeutral,
  readActions,
} from "#src/input/profiles.ts";

function mapGamepad(game: GameId, snapshot?: GamepadSnapshot) {
  const profile = defaultPad(game, true);
  return controllerState(
    readActions(profile.bindings, undefined, undefined, snapshot),
    profile,
    game === "mk64",
  );
}

function pad(
  values: Readonly<Record<number, number>>,
  axes = [0, 0, 0, 0],
): GamepadSnapshot {
  return {
    axes,
    buttons: Array.from({ length: 16 }, (_unused, index) => ({
      pressed: (values[index] ?? 0) > 0.5,
      value: values[index] ?? 0,
    })),
  };
}

describe("Arcade controller profiles", () => {
  it("preserves N64 left-trigger Z and alternate B mappings", () => {
    const state = mapGamepad("mk64", pad({ 2: 1, 6: 0.45 }, [1, 0, -0.5, 0]));
    expect(state.buttons).toEqual(["b", "z"]);
    expect(state.stickX).toBe(1);
    expect(state.cStickX).toBe(-0.5);
  });

  it("admits a resting N64 gamepad inside the deadzone without rewriting raw input", () => {
    const { deadzone } = defaultPad("mk64", true);
    const state = mapGamepad("mk64", pad({}, [0, 0, 0.01, -0.02]));
    expect(isNeutral(state, deadzone)).toBe(true);
    expect(state.cStickX).toBe(0.01);
    expect(isNeutral(mapGamepad("mk64", pad({ 0: 1 })), deadzone)).toBe(false);
    expect(
      isNeutral(mapGamepad("mk64", pad({}, [0, 0, 0.16, -0.16])), deadzone),
    ).toBe(false);
  });

  it("keeps half-pulled GameCube triggers distinct from a full digital click", () => {
    const half = mapGamepad("melee", pad({ 6: 0.5, 7: 0.25 }));
    expect(half.buttons).toEqual([]);
    expect(half.triggerL).toBe(0.5);
    expect(half.triggerR).toBe(0.25);
    expect(mapGamepad("melee", pad({ 6: 1, 7: 1, 8: 1 })).buttons).toEqual([
      "z",
      "l",
      "r",
    ]);
  });

  it("centers resting sticks and keeps GameCube C-stick analog", () => {
    const state = mapGamepad("melee", pad({}, [0.1, -0.1, 1, 0]));
    expect(state.stickX).toBe(0);
    expect(state.stickY).toBe(0);
    expect(state.cStickX).toBe(1);
    expect(state.buttons).toEqual([]);
    expect(mapGamepad("melee")).toEqual({
      buttons: [],
      stickX: 0,
      stickY: 0,
      cStickX: 0,
      cStickY: 0,
      triggerL: 0,
      triggerR: 0,
    });
  });

  it("calibrates a raw axis without generating a digital shoulder press", () => {
    const profile = defaultPad("brawl", false);
    const bindings = {
      "trigger-l": [{ kind: "axis" as const, index: 0, rest: -1, end: 0.5 }],
    };
    const read = readActions(bindings, undefined, undefined, pad({}, [0.5]));
    expect(controllerState(read, profile)).toMatchObject({
      triggerL: 1,
      buttons: [],
    });
    expect(mapGamepad("brawl", pad({}, [0, -1])).stickY).toBe(1);
  });
});
