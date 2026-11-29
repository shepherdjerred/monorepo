import { describe, expect, it } from "vitest";
import { neutralController } from "@arcade/common/protocol.ts";
import { mergeControls } from "#src/input/merge.ts";
import type { GameId } from "@arcade/common/catalog.ts";
import {
  normalizeControlCode,
  resolveControlCode,
} from "#src/input/keyboard.ts";
import {
  controllerState,
  defaultProfile,
  readActions,
} from "#src/input/profiles.ts";

function readKeyboard(codes: ReadonlySet<string>, game: GameId) {
  return controllerState(
    readActions(defaultProfile(game).desktop, codes),
    undefined,
    game === "mk64",
  );
}

describe("independent input sources", () => {
  it("resolves virtual keyboards without physical key codes", () => {
    const codes = new Set(["KeyW", "ArrowUp"]);
    expect(resolveControlCode({ code: "", key: "w" }, codes)).toBe("KeyW");
    expect(resolveControlCode({ code: "", key: "ArrowUp" }, codes)).toBe(
      "ArrowUp",
    );
    expect(resolveControlCode({ code: "", key: "F13" }, codes)).toBeUndefined();
    const virtualEvent = { code: "Unidentified", key: "w" };
    expect(normalizeControlCode(virtualEvent)).toBe("KeyW");
    expect(resolveControlCode(virtualEvent, codes)).toBe("KeyW");
    expect(normalizeControlCode({ code: "KeyW", key: "z" })).toBe("KeyW");
    expect(
      normalizeControlCode({ code: "Unidentified", key: "Unidentified" }),
    ).toBeUndefined();
  });
  it("keeps touch D-pad presses separate from analog movement", () => {
    const state = mergeControls(
      neutralController,
      { ...neutralController, buttons: ["up"], stickX: 0.5 },
      neutralController,
    );
    expect(state.buttons).toEqual(["up"]);
    expect(state.stickX).toBe(0.5);
    expect(state.stickY).toBe(0);
  });
  it("steers with the keyboard without sending a GameCube taunt and combines triggers", () => {
    const state = mergeControls(
      { ...neutralController, triggerR: 0.4 },
      { ...neutralController, triggerR: 0.7 },
      readKeyboard(new Set(["ArrowUp", "KeyQ"]), "melee"),
    );
    expect(state.buttons).toEqual(["l"]);
    expect(state.stickY).toBe(1);
    expect(state.triggerL).toBe(1);
    expect(state.triggerR).toBe(0.7);
  });
  it("preserves MK64 driving bindings and its digital menu pad", () => {
    const input = readKeyboard(
      new Set(["KeyW", "KeyD", "ArrowUp", "ShiftLeft", "KeyE"]),
      "mk64",
    );
    const state = mergeControls(neutralController, neutralController, input);
    expect(state.buttons).toEqual(["a", "z", "r", "up"]);
    expect(state.stickX).toBe(1);
    expect(state.stickY).toBe(0);
    expect(state.triggerR).toBe(0);
  });
  it("does not activate removed MK64 shoulder bindings through analog aliases", () => {
    const { desktop } = defaultProfile("mk64");
    expect(desktop["trigger-l"]).toBeUndefined();
    expect(desktop["trigger-r"]).toBeUndefined();
    const state = controllerState(
      readActions(
        {
          ...desktop,
          l: [],
          r: [],
          "trigger-l": [{ kind: "key", code: "KeyQ" }],
          "trigger-r": [{ kind: "key", code: "ShiftLeft" }],
        },
        new Set(["KeyQ", "ShiftLeft"]),
      ),
      undefined,
      true,
    );
    expect(state).toEqual(neutralController);
  });
  it("keeps keyboard aliases held until both keys release and clamps combined axes", () => {
    const state = readKeyboard(
      new Set(["Space", "KeyW", "KeyA", "KeyD"]),
      "mk64",
    );
    expect(state.buttons).toEqual(["a"]);
    expect(state.stickX).toBe(0);
    expect(readKeyboard(new Set(["Space"]), "mk64").buttons).toEqual(["a"]);
    expect(
      mergeControls(
        { ...neutralController, stickX: 1 },
        neutralController,
        readKeyboard(new Set(["KeyD"]), "melee"),
      ).stickX,
    ).toBe(1);
    expect(readKeyboard(new Set(), "mk64")).toEqual(neutralController);
  });
});
