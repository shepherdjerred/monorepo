import type { EntityState } from "@shepherdjerred/home-assistant";
import {
  ADAPTIVE_LIGHTING_SLEEP_SWITCHES,
  ADAPTIVE_LIGHTING_SWITCHES,
  clampBrightnessPct,
  COZY_DIM_PRESET,
  DIM_STEP_PCT,
  FULL_BRIGHT_PRESET,
  HUE_EVENT_ACTIONS,
  LIVING_ROOM_TV_LIGHTS,
  roomAdaptiveGroups,
  rotaryBrightnessDelta,
  TV_ENTERTAINMENT_SENSOR,
  type AdaptiveLightGroup,
  type HueButtonAction,
  type HueRoom,
} from "#shared/infra/hue-lighting.ts";

const UNAVAILABLE_STATES = new Set(["unavailable", "unknown"]);

export type HueStateChangedTransition = {
  readonly entityId: string;
  readonly oldState: string;
  readonly newState: string;
  readonly newAttributes?: Record<string, unknown> | undefined;
};

type HueRestLike = {
  getState: (entityId: string) => Promise<EntityState>;
  callService: (
    domain: string,
    service: string,
    data: Record<string, unknown>,
  ) => Promise<unknown>;
};

function isUnavailable(state: string): boolean {
  return UNAVAILABLE_STATES.has(state.trim().toLowerCase());
}

async function readStateOrUndefined(
  rest: HueRestLike,
  entityId: string,
): Promise<EntityState | undefined> {
  try {
    return await rest.getState(entityId);
  } catch {
    return undefined;
  }
}

type HueSyncState = "on" | "off" | "unknown";

async function readHueSyncState(rest: HueRestLike): Promise<HueSyncState> {
  const state = await readStateOrUndefined(rest, TV_ENTERTAINMENT_SENSOR);
  if (state?.state === "on") return "on";
  if (state?.state === "off") return "off";
  return "unknown";
}

async function readAvailableLightStates(
  rest: HueRestLike,
  lights: readonly string[],
): Promise<EntityState[]> {
  const states = await Promise.all(
    lights.map((light) => readStateOrUndefined(rest, light)),
  );
  return states.flatMap((state) =>
    state !== undefined && !isUnavailable(state.state) ? [state] : [],
  );
}

async function clearManualControl(
  rest: HueRestLike,
  adaptiveSwitch: string,
  lights: readonly string[],
): Promise<void> {
  await rest.callService("adaptive_lighting", "set_manual_control", {
    entity_id: adaptiveSwitch,
    lights,
    manual_control: false,
  });
}

async function forAvailableGroupLights(
  rest: HueRestLike,
  groups: readonly AdaptiveLightGroup[],
  run: (
    group: AdaptiveLightGroup,
    entityIds: readonly string[],
  ) => Promise<void>,
): Promise<void> {
  for (const group of groups) {
    const available = await readAvailableLightStates(rest, group.lights);
    if (available.length === 0) continue;
    await run(
      group,
      available.map((light) => light.entity_id),
    );
  }
}

async function turnOnAdaptive(
  rest: HueRestLike,
  groups: readonly AdaptiveLightGroup[],
): Promise<void> {
  await forAvailableGroupLights(rest, groups, async (group, entityIds) => {
    await clearManualControl(rest, group.adaptiveSwitch, entityIds);
    await rest.callService("adaptive_lighting", "apply", {
      entity_id: group.adaptiveSwitch,
      lights: entityIds,
      turn_on_lights: true,
      adapt_brightness: true,
      adapt_color: true,
      transition: 1,
    });
  });
}

async function turnOffRoom(
  rest: HueRestLike,
  groups: readonly AdaptiveLightGroup[],
): Promise<void> {
  await forAvailableGroupLights(rest, groups, async (group, entityIds) => {
    await rest.callService("light", "turn_off", { entity_id: entityIds });
    await clearManualControl(rest, group.adaptiveSwitch, entityIds);
  });
}

async function applyPreset(
  rest: HueRestLike,
  groups: readonly AdaptiveLightGroup[],
  preset: {
    readonly brightness_pct: number;
    readonly color_temp_kelvin: number;
    readonly transition: number;
  },
): Promise<void> {
  const lights = groups.flatMap((group) => group.lights);
  const available = await readAvailableLightStates(rest, lights);
  if (available.length === 0) return;
  await rest.callService("light", "turn_on", {
    entity_id: available.map((light) => light.entity_id),
    brightness_pct: preset.brightness_pct,
    color_temp_kelvin: preset.color_temp_kelvin,
    transition: preset.transition,
  });
}

async function stepRoomBrightness(
  rest: HueRestLike,
  groups: readonly AdaptiveLightGroup[],
  deltaPct: number,
  transition: number,
): Promise<void> {
  const lights = groups.flatMap((group) => group.lights);
  const available = await readAvailableLightStates(rest, lights);
  const lit = available.filter((light) => light.state === "on");
  if (lit.length === 0) return;

  const brightnessValues = lit.flatMap((light) => {
    const value = light.attributes["brightness"];
    return typeof value === "number" ? [value] : [];
  });
  const currentPct =
    brightnessValues.length > 0
      ? (brightnessValues.reduce((sum, value) => sum + value, 0) /
          brightnessValues.length /
          255) *
        100
      : 50;
  const targetPct = clampBrightnessPct(currentPct + deltaPct);
  await rest.callService("light", "turn_on", {
    entity_id: lit.map((light) => light.entity_id),
    brightness_pct: targetPct,
    transition,
  });
}

async function toggleRoom(
  rest: HueRestLike,
  groups: readonly AdaptiveLightGroup[],
): Promise<void> {
  const lights = groups.flatMap((group) => group.lights);
  const available = await readAvailableLightStates(rest, lights);
  const anyOn = available.some((light) => light.state === "on");
  await (anyOn ? turnOffRoom(rest, groups) : turnOnAdaptive(rest, groups));
}

async function toggleBedroomSleepMode(rest: HueRestLike): Promise<void> {
  await rest.callService("switch", "toggle", {
    entity_id: ADAPTIVE_LIGHTING_SLEEP_SWITCHES.bedroom,
  });
}

async function applyHueSyncState(
  rest: HueRestLike,
  syncActive: boolean,
): Promise<void> {
  if (syncActive) {
    await rest.callService("switch", "turn_off", {
      entity_id: ADAPTIVE_LIGHTING_SWITCHES.tvAmbiance,
    });
    return;
  }

  await rest.callService("switch", "turn_on", {
    entity_id: ADAPTIVE_LIGHTING_SWITCHES.tvAmbiance,
  });
  const available = await readAvailableLightStates(rest, LIVING_ROOM_TV_LIGHTS);
  if (available.length === 0) return;
  const entityIds = available.map((light) => light.entity_id);
  await rest.callService("adaptive_lighting", "set_manual_control", {
    entity_id: ADAPTIVE_LIGHTING_SWITCHES.tvAmbiance,
    lights: entityIds,
    manual_control: false,
  });
  const litIds = available
    .filter((light) => light.state === "on")
    .map((light) => light.entity_id);
  if (litIds.length > 0) {
    await rest.callService("adaptive_lighting", "apply", {
      entity_id: ADAPTIVE_LIGHTING_SWITCHES.tvAmbiance,
      lights: litIds,
      turn_on_lights: false,
      adapt_brightness: true,
      adapt_color: true,
      transition: 2,
    });
  }
}

/** Reconcile TV Ambiance Adaptive Lighting with Hue Sync on bridge startup/reconnect. */
export async function syncHueSyncAdaptiveLighting(
  rest: HueRestLike,
): Promise<void> {
  const syncState = await readHueSyncState(rest);
  if (syncState === "unknown") return;
  await applyHueSyncState(rest, syncState === "on");
}

async function executeButtonAction(
  rest: HueRestLike,
  action: HueButtonAction,
  eventType: string,
  steps: number | undefined,
): Promise<void> {
  const skipTvStrips =
    action.room === "living_room"
      ? (await readHueSyncState(rest)) !== "off"
      : false;
  const groups = roomAdaptiveGroups(action.room, skipTvStrips);

  if (action.kind === "rotary") {
    const delta = rotaryBrightnessDelta(eventType, steps);
    if (delta !== undefined) {
      await stepRoomBrightness(rest, groups, delta, 0.3);
    }
    return;
  }

  if (action.kind === "dim_up" || action.kind === "dim_down") {
    if (eventType !== "initial_press" && eventType !== "repeat") return;
    const delta = action.kind === "dim_up" ? DIM_STEP_PCT : -DIM_STEP_PCT;
    await stepRoomBrightness(rest, groups, delta, 0.3);
    return;
  }

  if (eventType === "long_press") {
    await handleLongPress(rest, action, groups);
    return;
  }

  if (eventType !== pressTrigger(action)) return;
  await handlePress(rest, action.kind, groups);
}

/** Bedroom Off/Toggle holds toggle sleep mode and must not also switch lights. */
function holdTogglesSleepMode(action: HueButtonAction): boolean {
  return (
    action.room === "bedroom" &&
    (action.kind === "off" || action.kind === "toggle")
  );
}

/**
 * Hue delivers `short_release` about a second after `initial_press`, so act on
 * the press unless a hold on the same button means something incompatible.
 */
function pressTrigger(
  action: HueButtonAction,
): "initial_press" | "short_release" {
  return holdTogglesSleepMode(action) ? "short_release" : "initial_press";
}

async function handlePress(
  rest: HueRestLike,
  kind: Exclude<HueButtonAction["kind"], "rotary" | "dim_up" | "dim_down">,
  groups: readonly AdaptiveLightGroup[],
): Promise<void> {
  switch (kind) {
    case "adaptive_on":
      await turnOnAdaptive(rest, groups);
      return;
    case "off":
      await turnOffRoom(rest, groups);
      return;
    case "toggle":
      await toggleRoom(rest, groups);
      return;
    case "cozy_dim":
      await applyPreset(rest, groups, COZY_DIM_PRESET);
      return;
    case "full_bright":
      await applyPreset(rest, groups, FULL_BRIGHT_PRESET);
  }
}

async function handleLongPress(
  rest: HueRestLike,
  action: HueButtonAction,
  groups: readonly AdaptiveLightGroup[],
): Promise<void> {
  if (action.kind === "adaptive_on" && action.room !== "living_room") {
    await applyPreset(rest, groups, FULL_BRIGHT_PRESET);
    return;
  }
  if (holdTogglesSleepMode(action)) {
    await toggleBedroomSleepMode(rest);
  }
}

const roomQueues = new Map<HueRoom, Promise<true>>();

/**
 * Runs a room's actions in arrival order. State changes are dispatched
 * concurrently, so a hold's preset could otherwise finish before the press.
 */
async function runInRoomOrder(
  room: HueRoom,
  run: () => Promise<void>,
): Promise<void> {
  const previous = roomQueues.get(room);
  const finished = Promise.withResolvers<true>();
  roomQueues.set(room, finished.promise);
  try {
    await previous;
    await run();
  } finally {
    // Release on failure too, so one bad press cannot block the room.
    finished.resolve(true);
  }
}

export function isHueLightingEntity(entityId: string): boolean {
  return (
    entityId === TV_ENTERTAINMENT_SENSOR ||
    Object.hasOwn(HUE_EVENT_ACTIONS, entityId)
  );
}

/**
 * Handles Hue Sync transitions and Hue dimmer/dial/smart-button `event.*`
 * transitions directly over HA REST (~20 ms local latency).
 * Returns true if the entity was handled.
 */
export async function handleHueLightingStateChanged(
  rest: HueRestLike,
  transition: HueStateChangedTransition,
): Promise<boolean> {
  const { entityId, oldState, newState, newAttributes } = transition;
  if (entityId === TV_ENTERTAINMENT_SENSOR) {
    if (newState === "on") {
      await applyHueSyncState(rest, true);
    } else if (newState === "off" && oldState !== "off") {
      await applyHueSyncState(rest, false);
    }
    return true;
  }

  const action = HUE_EVENT_ACTIONS[entityId];
  if (action === undefined) return false;

  // Ignore startup/reconnect transitions from unavailable/unknown so stale
  // last-press timestamps never re-fire lights on HA restart.
  if (isUnavailable(oldState) || isUnavailable(newState)) {
    return true;
  }

  const eventType = newAttributes?.["event_type"];
  if (typeof eventType !== "string") return true;
  const rawSteps = newAttributes?.["steps"];
  const steps = typeof rawSteps === "number" ? rawSteps : undefined;

  await runInRoomOrder(action.room, () =>
    executeButtonAction(rest, action, eventType, steps),
  );
  return true;
}
