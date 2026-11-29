import { useSyncExternalStore } from "react";
import { z } from "zod";
import type { GameId } from "@arcade/common/catalog.ts";
import {
  ControllerSchema,
  neutralController,
  type ControllerState,
} from "@arcade/common/protocol.ts";
import {
  cubeButtons,
  n64Buttons,
  stick,
  type GamepadSnapshot,
} from "./gamepad.ts";
import { cube, nintendo64 } from "./keyboard.ts";

const directions = [
  "stick-up",
  "stick-down",
  "stick-left",
  "stick-right",
  "c-stick-up",
  "c-stick-down",
  "c-stick-left",
  "c-stick-right",
] as const;
const ButtonSchema = ControllerSchema.shape.buttons.element;
const ActionSchema = z.union([
  ButtonSchema,
  z.enum([...directions, "trigger-l", "trigger-r", "select"]),
]);
export type InputAction = z.infer<typeof ActionSchema>;
const pressedValue = z.number().min(-1).max(1);
const BindingSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("key"), code: z.string().min(1).max(40) }),
  z.object({
    kind: z.literal("mouse"),
    button: z.number().int().min(0).max(4),
  }),
  z.object({
    kind: z.literal("button"),
    index: z.number().int().min(0).max(255),
    threshold: z.number().min(0.1).max(1).optional(),
  }),
  z
    .object({
      kind: z.literal("axis"),
      index: z.number().int().min(0).max(255),
      rest: pressedValue,
      end: pressedValue,
    })
    .refine(({ rest, end }) => Math.abs(rest - end) >= 0.1),
]);
export type Binding = z.infer<typeof BindingSchema>;
const BindingsSchema = z.partialRecord(
  ActionSchema,
  z.array(BindingSchema).max(8),
);
export type Bindings = z.infer<typeof BindingsSchema>;
const DeviceSchema = z.object({
  bindings: BindingsSchema,
  deadzone: z.number().min(0).max(0.6),
  invertY: z.boolean(),
  invertCY: z.boolean(),
});
export type DeviceProfile = z.infer<typeof DeviceSchema>;
const ProfileSchema = z.object({
  version: z.literal(1),
  desktop: BindingsSchema,
  devices: z.record(z.string(), DeviceSchema),
  preferredPad: z.string().nullable(),
  mouseSteering: z.enum(["off", "main", "c-stick"]),
});
export type InputProfile = z.infer<typeof ProfileSchema>;
type PhysicalButton = ControllerState["buttons"][number];
const emeraldKeys: Readonly<Record<string, InputAction>> = {
  ArrowUp: "up",
  KeyW: "up",
  ArrowDown: "down",
  KeyS: "down",
  ArrowLeft: "left",
  KeyA: "left",
  ArrowRight: "right",
  KeyD: "right",
  KeyZ: "a",
  KeyX: "b",
  KeyQ: "l",
  KeyE: "r",
  Enter: "start",
  ShiftLeft: "select",
};
const axisActions = {
  stickX: ["stick-left", "stick-right"],
  stickY: ["stick-down", "stick-up"],
  cStickX: ["c-stick-left", "c-stick-right"],
  cStickY: ["c-stick-down", "c-stick-up"],
} as const;

export function actionsForGame(game: GameId): readonly InputAction[] {
  if (game === "emerald")
    return [
      "up",
      "down",
      "left",
      "right",
      "a",
      "b",
      "l",
      "r",
      "start",
      "select",
    ];
  if (game === "mk64")
    return [
      "a",
      "b",
      "z",
      "l",
      "r",
      "start",
      "up",
      "down",
      "left",
      "right",
      "c-up",
      "c-down",
      "c-left",
      "c-right",
      ...directions,
    ];
  return [
    "a",
    "b",
    "x",
    "y",
    "z",
    "l",
    "r",
    "trigger-l",
    "trigger-r",
    "start",
    "up",
    "down",
    "left",
    "right",
    ...directions,
  ];
}

function add(bindings: Bindings, action: InputAction, binding: Binding) {
  (bindings[action] ??= []).push(binding);
}

function appendDesktop(bindings: Bindings, code: string, action: InputAction) {
  add(bindings, action, { kind: "key", code });
  if (action === "l" || action === "r")
    add(bindings, action === "l" ? "trigger-l" : "trigger-r", {
      kind: "key",
      code,
    });
}

function defaultDesktop(game: GameId): Bindings {
  const bindings: Bindings = {};
  if (game === "emerald") {
    for (const [code, action] of Object.entries(emeraldKeys))
      add(bindings, action, { kind: "key", code });
    return bindings;
  }
  for (const [code, binding] of Object.entries(
    game === "mk64" ? nintendo64 : cube,
  )) {
    if (binding === undefined) continue;
    const action =
      "button" in binding
        ? binding.button
        : axisActions[binding.axis][binding.value > 0 ? 1 : 0];
    appendDesktop(bindings, code, action);
  }
  return bindings;
}

const emeraldButtons: Readonly<Record<number, InputAction>> = {
  0: "a",
  1: "b",
  4: "l",
  5: "r",
  8: "select",
  9: "start",
  12: "up",
  13: "down",
  14: "left",
  15: "right",
};
const mainAxes = [
  ["stick-left", 0, -1],
  ["stick-right", 0, 1],
  ["stick-up", 1, -1],
  ["stick-down", 1, 1],
] as const;
const emeraldAxes = [
  ["left", 0, -1],
  ["right", 0, 1],
  ["up", 1, -1],
  ["down", 1, 1],
] as const;
const secondaryAxes = [
  ["c-stick-left", 2, -1],
  ["c-stick-right", 2, 1],
  ["c-stick-up", 3, -1],
  ["c-stick-down", 3, 1],
] as const;

function defaultPadBindings(game: GameId): Bindings {
  const bindings: Bindings = {};
  const buttons =
    game === "emerald"
      ? emeraldButtons
      : game === "mk64"
        ? n64Buttons
        : cubeButtons;
  const axes =
    game === "emerald" ? emeraldAxes : [...mainAxes, ...secondaryAxes];
  for (const [index, action] of Object.entries(buttons))
    add(bindings, action, { kind: "button", index: Number(index) });
  for (const [action, index, end] of axes)
    add(bindings, action, { kind: "axis", index, rest: 0, end });
  if (game === "emerald") return bindings;

  add(bindings, "trigger-l", { kind: "button", index: 6 });
  add(bindings, "trigger-r", { kind: "button", index: 7 });
  if (game !== "mk64") {
    add(bindings, "l", { kind: "button", index: 6, threshold: 0.95 });
    add(bindings, "r", { kind: "button", index: 7, threshold: 0.95 });
  }
  return bindings;
}

export function defaultPad(game: GameId, standard: boolean): DeviceProfile {
  return {
    bindings: standard ? defaultPadBindings(game) : {},
    deadzone: 0.18,
    invertY: false,
    invertCY: false,
  };
}

export function defaultProfile(game: GameId): InputProfile {
  return {
    version: 1,
    desktop: defaultDesktop(game),
    devices: {},
    preferredPad: null,
    mouseSteering: "off",
  };
}

export function padKey(pad: Gamepad): string {
  return JSON.stringify([
    pad.id,
    pad.mapping,
    pad.buttons.length,
    pad.axes.length,
  ]);
}

export function padProfile(
  game: GameId,
  profile: InputProfile,
  pad: Gamepad,
): DeviceProfile {
  return (
    profile.devices[padKey(pad)] ?? defaultPad(game, pad.mapping === "standard")
  );
}

export function connectedPads(): Gamepad[] {
  try {
    return "getGamepads" in navigator
      ? [...navigator.getGamepads()].flatMap((pad) =>
          pad?.connected === true ? [pad] : [],
        )
      : [];
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== "SecurityError")
      throw error;
    return [];
  }
}

export function selectPad(
  pads: Gamepad[],
  profile: InputProfile,
  index?: number,
): Gamepad | undefined {
  if (index !== undefined) {
    const selected = pads.find(
      (pad) => pad.index === index && padKey(pad) === profile.preferredPad,
    );
    if (selected !== undefined) return selected;
  }
  return profile.preferredPad === null
    ? pads[0]
    : pads.find((pad) => padKey(pad) === profile.preferredPad);
}

export function bindingLabel(binding: Binding): string {
  switch (binding.kind) {
    case "key":
      return binding.code
        .replace(/^(?:Key|Digit)/, "")
        .replace(/^Arrow/, "")
        .replace(/^(Shift|Control|Alt)(Left|Right)$/, "$2 $1");
    case "mouse":
      return (
        ["Left mouse", "Middle mouse", "Right mouse", "Mouse 4", "Mouse 5"][
          binding.button
        ] ?? "Mouse"
      );
    case "button":
      return `Pad button ${String(binding.index + 1)}${binding.threshold === 0.95 ? " (full press)" : ""}`;
    case "axis":
      return `Pad axis ${String(binding.index + 1)}${binding.end > binding.rest ? "+" : "−"}`;
  }
}

function value(
  binding: Binding,
  keys: ReadonlySet<string>,
  mouse: ReadonlySet<number>,
  pad?: GamepadSnapshot,
): number {
  switch (binding.kind) {
    case "key":
      return Number(keys.has(binding.code));
    case "mouse":
      return Number(mouse.has(binding.button));
    case "button": {
      const button = pad?.buttons[binding.index];
      if (button === undefined) return 0;
      if (binding.threshold !== undefined)
        return Number(button.value >= binding.threshold);
      return button.pressed ? Math.max(button.value, 0.41) : button.value;
    }
    case "axis": {
      const sample = pad?.axes[binding.index];
      return sample === undefined
        ? 0
        : Math.max(
            0,
            Math.min(1, (sample - binding.rest) / (binding.end - binding.rest)),
          );
    }
  }
}

const noKeys = new Set<string>();
const noMouse = new Set<number>();
export function readActions(
  bindings: Bindings,
  keys: ReadonlySet<string> = noKeys,
  mouse: ReadonlySet<number> = noMouse,
  pad?: GamepadSnapshot,
): (action: InputAction) => number {
  return (action) =>
    Math.max(
      0,
      ...(bindings[action] ?? []).map((binding) =>
        value(binding, keys, mouse, pad),
      ),
    );
}

export function controllerState(
  read: (action: InputAction) => number,
  device?: DeviceProfile,
  rawSecondary = false,
): ControllerState {
  const [x, y] = [
    read("stick-right") - read("stick-left"),
    read("stick-up") - read("stick-down"),
  ];
  const [cx, cy] = [
    read("c-stick-right") - read("c-stick-left"),
    read("c-stick-up") - read("c-stick-down"),
  ];
  const main = device
    ? stick(x, device.invertY ? y : -y, device.deadzone)
    : { x, y };
  const secondaryY = device?.invertCY === true ? -cy : cy;
  const secondary =
    device && !rawSecondary
      ? stick(cx, -secondaryY, device.deadzone)
      : { x: cx, y: secondaryY };
  return {
    ...neutralController,
    buttons: ButtonSchema.options.filter(
      (button: PhysicalButton) => read(button) > 0.4,
    ),
    stickX: main.x,
    stickY: main.y,
    cStickX: secondary.x,
    cStickY: secondary.y,
    triggerL: read("trigger-l"),
    triggerR: read("trigger-r"),
  };
}

export function isNeutral(state: ControllerState): boolean {
  return (
    state.buttons.length === 0 &&
    state.stickX === 0 &&
    state.stickY === 0 &&
    state.cStickX === 0 &&
    state.cStickY === 0 &&
    state.triggerL < 0.05 &&
    state.triggerR < 0.05
  );
}

const storagePrefix = "arcade-input-v1:";
const profiles = new Map<GameId, InputProfile>();
const selectedLabels = new Map<GameId, DeviceProfile>();
const listeners = new Set<() => void>();
function notify() {
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function readProfile(game: GameId): InputProfile {
  const cached = profiles.get(game);
  if (cached !== undefined) return cached;
  let profile = defaultProfile(game);
  try {
    const raw = globalThis.localStorage.getItem(storagePrefix + game);
    if (raw !== null) {
      const parsed = ProfileSchema.safeParse(JSON.parse(raw));
      if (parsed.success) profile = parsed.data;
    }
  } catch {
    // Keep the in-memory profile when storage is unavailable.
  }
  profiles.set(game, profile);
  return profile;
}

export function saveProfile(game: GameId, profile: InputProfile): void {
  profiles.set(game, profile);
  try {
    globalThis.localStorage.setItem(
      storagePrefix + game,
      JSON.stringify(profile),
    );
  } catch {
    // A blocked storage permission still allows remapping for this page.
  }
  notify();
}

export function useInputProfile(game: GameId): InputProfile {
  return useSyncExternalStore(subscribe, () => readProfile(game));
}

export function publishSelectedPad(
  game: GameId,
  device: DeviceProfile | undefined,
): void {
  if (device === undefined) selectedLabels.delete(game);
  else selectedLabels.set(game, device);
  notify();
}

export function useBindingLabels(
  game: GameId,
): (action: string) => string | undefined {
  const profile = useInputProfile(game);
  const pad = useSyncExternalStore(subscribe, () => selectedLabels.get(game));
  return (action) => {
    const key = ActionSchema.safeParse(action);
    if (!key.success) return;
    const labels = [
      ...(profile.desktop[key.data] ?? []),
      ...(pad?.bindings[key.data] ?? []),
    ].map((binding) => bindingLabel(binding));
    return labels.length > 0 ? labels.join(" / ") : undefined;
  };
}
