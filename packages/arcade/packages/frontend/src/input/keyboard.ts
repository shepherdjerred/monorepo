import type { ControllerState } from "@arcade/common/protocol.ts";

type Button = ControllerState["buttons"][number];
type Axis = "stickX" | "stickY" | "cStickX" | "cStickY";
type Binding = { button: Button } | { axis: Axis; value: number };
export const cube: Readonly<Record<string, Binding | undefined>> = {
  KeyW: { axis: "stickY", value: 1 },
  ArrowUp: { axis: "stickY", value: 1 },
  KeyS: { axis: "stickY", value: -1 },
  ArrowDown: { axis: "stickY", value: -1 },
  KeyA: { axis: "stickX", value: -1 },
  ArrowLeft: { axis: "stickX", value: -1 },
  KeyD: { axis: "stickX", value: 1 },
  ArrowRight: { axis: "stickX", value: 1 },
  Space: { button: "a" },
  ShiftLeft: { button: "b" },
  KeyX: { button: "x" },
  KeyY: { button: "y" },
  KeyZ: { button: "z" },
  KeyQ: { button: "l" },
  KeyE: { button: "r" },
  Enter: { button: "start" },
  KeyI: { axis: "cStickY", value: 1 },
  KeyK: { axis: "cStickY", value: -1 },
  KeyJ: { axis: "cStickX", value: -1 },
  KeyL: { axis: "cStickX", value: 1 },
};
export const nintendo64: Readonly<Record<string, Binding | undefined>> = {
  KeyW: { button: "a" },
  Space: { button: "a" },
  KeyS: { button: "b" },
  KeyA: { axis: "stickX", value: -1 },
  KeyD: { axis: "stickX", value: 1 },
  KeyR: { axis: "stickY", value: 1 },
  KeyF: { axis: "stickY", value: -1 },
  ArrowUp: { button: "up" },
  ArrowDown: { button: "down" },
  ArrowLeft: { button: "left" },
  ArrowRight: { button: "right" },
  ShiftLeft: { button: "r" },
  ShiftRight: { button: "r" },
  KeyQ: { button: "l" },
  KeyE: { button: "z" },
  KeyZ: { button: "z" },
  Enter: { button: "start" },
  KeyP: { button: "start" },
  KeyI: { button: "c-up" },
  KeyK: { button: "c-down" },
  KeyJ: { button: "c-left" },
  KeyL: { button: "c-right" },
};

export function resolveControlCode(
  event: { code: string; key: string },
  codes: ReadonlySet<string>,
): string | undefined {
  if (event.code && event.code !== "Unidentified")
    return codes.has(event.code) ? event.code : undefined;
  const key = event.key;
  const code = /^[a-z]$/i.test(key)
    ? `Key${key.toUpperCase()}`
    : key === " "
      ? "Space"
      : key === "Shift"
        ? "ShiftLeft"
        : key;
  return codes.has(code) ? code : undefined;
}
