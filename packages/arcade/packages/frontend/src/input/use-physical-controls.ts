import { useEffect, useRef } from "react";
import type { GameId } from "@arcade/common/catalog.ts";
import {
  neutralController,
  type ControllerState,
} from "@arcade/common/protocol.ts";
import { mergeControls } from "./merge.ts";
import { resolveControlCode } from "./keyboard.ts";
import {
  actionsForGame,
  connectedPads,
  controllerState,
  isNeutral,
  padKey,
  padProfile,
  publishSelectedPad,
  readActions,
  selectPad,
  type DeviceProfile,
  type InputAction,
  type InputProfile,
} from "./profiles.ts";

const gameSurface = "[data-arcade-play-surface]";
const interactiveTarget =
  "button, a, input, textarea, select, summary, [contenteditable], [data-control-settings]";
const sharedCommands: Partial<Record<InputAction, string>> = {
  l: "lb",
  r: "rb",
};
const clamp = (value: number) => Math.max(-1, Math.min(1, value));

function playSurface(target: EventTarget | null) {
  return target instanceof HTMLElement
    ? target.closest<HTMLElement>(gameSurface)
    : null;
}

function publishShared(
  actions: readonly InputAction[],
  active: Set<InputAction>,
  read: (action: InputAction) => number,
  tap: ((command: string) => void) | undefined,
) {
  for (const action of actions) {
    const threshold = active.has(action) ? 0.35 : 0.5;
    const pressed = read(action) >= threshold;
    if (!pressed) active.delete(action);
    else if (!active.has(action)) {
      active.add(action);
      tap?.(sharedCommands[action] ?? action);
    }
  }
}

function mouseSteering(
  stick: InputProfile["mouseSteering"],
  pointer?: { dx: number; dy: number },
): ControllerState {
  const state = { ...neutralController };
  if (pointer === undefined) return state;
  if (stick === "main") {
    state.stickX = pointer.dx;
    state.stickY = pointer.dy;
  }
  if (stick === "c-stick") {
    state.cStickX = pointer.dx;
    state.cStickY = pointer.dy;
  }
  return state;
}

export function usePhysicalControls(options: {
  game: GameId;
  enabled: boolean;
  profile: InputProfile;
  index: number | undefined;
  state?: (value: ControllerState) => void;
  tap?: (command: string) => void;
  reset?: () => void;
}) {
  const { game, enabled, profile, index } = options;
  const callback = useRef(options);
  callback.current = options;
  useEffect(() => {
    const keys = new Set<string>();
    const mouse = new Set<number>();
    const active = new Set<InputAction>();
    const desktopBindings = Object.values(profile.desktop).flat();
    const codes = new Set(
      desktopBindings.flatMap((binding) =>
        binding.kind === "key" ? [binding.code] : [],
      ),
    );
    const mouseButtons = new Set(
      desktopBindings.flatMap((binding) =>
        binding.kind === "mouse" ? [binding.button] : [],
      ),
    );
    let pointer:
      | {
          target: HTMLElement;
          id: number;
          x: number;
          y: number;
          dx: number;
          dy: number;
        }
      | undefined;
    let device: Gamepad | undefined;
    let config: DeviceProfile | undefined;
    let identity: string | undefined;
    let padReady = false;
    let previous = "";
    let frame = 0;
    const releasePointer = () => {
      const held = pointer;
      pointer = undefined;
      if (held?.target.hasPointerCapture(held.id) === true)
        held.target.releasePointerCapture(held.id);
    };
    const reset = () => {
      keys.clear();
      mouse.clear();
      active.clear();
      padReady = false;
      previous = "";
      releasePointer();
      callback.current.reset?.();
      callback.current.state?.(neutralController);
    };
    if (!enabled) {
      reset();
      return;
    }

    const publish = () => {
      if (document.hidden || !document.hasFocus()) return;
      const desktop = readActions(profile.desktop, keys, mouse);
      const physical = readActions(
        config?.bindings ?? {},
        undefined,
        undefined,
        device,
      );
      if (game === "emerald") {
        const actions = actionsForGame(game);
        if (!padReady)
          padReady = actions.every((action) => physical(action) < 0.35);
        publishShared(
          actions,
          active,
          (action) =>
            Math.max(desktop(action), padReady ? physical(action) : 0),
          callback.current.tap,
        );
        return;
      }
      const n64 = game === "mk64";
      const nextPad = controllerState(physical, config, n64);
      if (!padReady) padReady = isNeutral(nextPad, n64 ? config?.deadzone : 0);
      const state = mergeControls(
        padReady ? nextPad : neutralController,
        mouseSteering(profile.mouseSteering, pointer),
        controllerState(desktop, undefined, n64),
      );
      const serialized = JSON.stringify(state);
      if (serialized === previous) return;
      previous = serialized;
      callback.current.state?.(state);
    };
    const poll = () => {
      device = selectPad(connectedPads(), profile, index);
      const nextIdentity =
        device === undefined
          ? undefined
          : JSON.stringify([device.index, padKey(device)]);
      const changed = identity !== nextIdentity;
      if (changed) {
        identity = nextIdentity;
        padReady = false;
        config =
          device === undefined ? undefined : padProfile(game, profile, device);
        publishSelectedPad(game, config);
      }
      if (changed || device !== undefined) publish();
      frame = requestAnimationFrame(poll);
    };
    const keydown = (event: KeyboardEvent) => {
      if (
        event.repeat ||
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        (event.target instanceof Element &&
          event.target.closest(interactiveTarget))
      )
        return;
      const code = resolveControlCode(event, codes);
      if (code === undefined) return;
      event.preventDefault();
      keys.add(code);
      publish();
    };
    const keyup = (event: KeyboardEvent) => {
      const code = resolveControlCode(event, codes);
      if (code !== undefined && keys.delete(code)) publish();
    };
    const pointerdown = (event: PointerEvent) => {
      if (
        game === "emerald" ||
        profile.mouseSteering === "off" ||
        event.button !== 0 ||
        event.pointerType !== "mouse"
      )
        return;
      const surface = playSurface(event.target);
      if (surface === null) return;
      surface.setPointerCapture(event.pointerId);
      pointer = {
        target: surface,
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        dx: 0,
        dy: 0,
      };
    };
    const pointermove = (event: PointerEvent) => {
      if (pointer?.id !== event.pointerId) return;
      if ((event.buttons & 1) === 0) releasePointer();
      else {
        pointer.dx = clamp((event.clientX - pointer.x) / 60);
        pointer.dy = clamp((pointer.y - event.clientY) / 60);
      }
      publish();
    };
    const pointerup = (event: PointerEvent) => {
      if (pointer?.id === event.pointerId) {
        releasePointer();
        publish();
      }
    };
    const pointercancel = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      mouse.clear();
      releasePointer();
      publish();
    };
    const lostPointerCapture = (event: PointerEvent) => {
      if (pointer?.id === event.pointerId) pointercancel(event);
    };
    const mouseDown = (event: MouseEvent) => {
      if (!mouseButtons.has(event.button) || playSurface(event.target) === null)
        return;
      event.preventDefault();
      mouse.add(event.button);
      publish();
    };
    const mouseUp = (event: MouseEvent) => {
      if (mouse.delete(event.button)) publish();
    };
    const suppressMouseAction = (event: MouseEvent) => {
      if (mouseButtons.has(event.button) && playSurface(event.target) !== null)
        event.preventDefault();
    };
    const visibility = () => {
      if (document.hidden) reset();
    };
    const disconnected = (event: GamepadEvent) => {
      if (device?.index !== event.gamepad.index) return;
      device = undefined;
      config = undefined;
      identity = undefined;
      publishSelectedPad(game, undefined);
      reset();
    };
    const controller = new AbortController();
    const listener = { signal: controller.signal };
    globalThis.addEventListener("keydown", keydown, listener);
    globalThis.addEventListener("keyup", keyup, listener);
    globalThis.addEventListener("pointerdown", pointerdown, listener);
    globalThis.addEventListener("pointerup", pointerup, listener);
    globalThis.addEventListener("pointermove", pointermove, listener);
    globalThis.addEventListener("pointercancel", pointercancel, listener);
    globalThis.addEventListener(
      "lostpointercapture",
      lostPointerCapture,
      listener,
    );
    globalThis.addEventListener("mousedown", mouseDown, listener);
    globalThis.addEventListener("mouseup", mouseUp, listener);
    globalThis.addEventListener("contextmenu", suppressMouseAction, listener);
    globalThis.addEventListener("auxclick", suppressMouseAction, listener);
    globalThis.addEventListener("blur", reset, listener);
    globalThis.addEventListener("gamepaddisconnected", disconnected, listener);
    document.addEventListener("visibilitychange", visibility, listener);
    frame = requestAnimationFrame(poll);
    return () => {
      cancelAnimationFrame(frame);
      controller.abort();
      publishSelectedPad(game, undefined);
      reset();
    };
  }, [game, enabled, profile, index]);
}
