import type { ControllerState } from "@arcade/common/protocol.ts";

type Button = ControllerState["buttons"][number];
export type GamepadSnapshot = {
  readonly buttons: readonly {
    readonly pressed: boolean;
    readonly value: number;
  }[];
  readonly axes: readonly number[];
};
export const n64Buttons: Readonly<Record<number, Button>> = {
  0: "a",
  1: "b",
  2: "b",
  4: "l",
  5: "r",
  6: "z",
  7: "r",
  9: "start",
  12: "up",
  13: "down",
  14: "left",
  15: "right",
};
export const cubeButtons: Readonly<Record<number, Button>> = {
  0: "a",
  1: "b",
  2: "x",
  3: "y",
  4: "l",
  5: "r",
  8: "z",
  9: "start",
  12: "up",
  13: "down",
  14: "left",
  15: "right",
};

export function stick(x: number, y: number, deadzone: number) {
  const magnitude = Math.hypot(x, y);
  if (magnitude <= deadzone) return { x: 0, y: 0 };
  const scaled = Math.min(1, (magnitude - deadzone) / (1 - deadzone));
  return {
    x: Math.round((x / magnitude) * scaled * 100) / 100,
    y: Math.round((-y / magnitude) * scaled * 100) / 100,
  };
}
