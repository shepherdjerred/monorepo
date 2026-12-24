import { describe, expect, test, vi } from "vitest";
import type { EntityState } from "@shepherdjerred/home-assistant";
import {
  ADAPTIVE_LIGHTING_SLEEP_SWITCHES,
  ADAPTIVE_LIGHTING_SWITCHES,
  BEDROOM_LIGHTS,
  COZY_DIM_PRESET,
  FULL_BRIGHT_PRESET,
  LIVING_ROOM_AMBIENT_LIGHTS,
  LIVING_ROOM_TV_LIGHTS,
  OFFICE_LIGHTS,
  rotaryBrightnessDelta,
  TV_ENTERTAINMENT_SENSOR,
} from "#shared/infra/hue-lighting.ts";
import {
  handleHueLightingStateChanged,
  syncHueSyncAdaptiveLighting,
} from "./hue-lighting.ts";

type ServiceCall = {
  domain: string;
  service: string;
  data: Record<string, unknown>;
};

function createMockRest(states: Record<string, EntityState>) {
  const calls: ServiceCall[] = [];
  const rest = {
    getState: vi.fn((entityId: string): Promise<EntityState> => {
      const found = states[entityId];
      if (found === undefined) {
        return Promise.reject(new Error(`Missing entity ${entityId}`));
      }
      return Promise.resolve(found);
    }),
    callService: vi.fn(
      (
        domain: string,
        service: string,
        data: Record<string, unknown>,
      ): Promise<void> => {
        calls.push({ domain, service, data });
        return Promise.resolve();
      },
    ),
  };
  return { rest, calls };
}

function entity(
  id: string,
  state: string,
  attributes: Record<string, unknown> = {},
): EntityState {
  return { entity_id: id, state, attributes };
}

describe("rotaryBrightnessDelta", () => {
  test("scales clockwise and counter-clockwise rotary steps into bounded percent deltas", () => {
    expect(rotaryBrightnessDelta("clock_wise", 15)).toBe(5);
    expect(rotaryBrightnessDelta("clock_wise", 45)).toBe(15);
    expect(rotaryBrightnessDelta("counter_clock_wise", 45)).toBe(-15);
    expect(rotaryBrightnessDelta("clock_wise", 300)).toBe(30);
    expect(rotaryBrightnessDelta("unknown", 45)).toBeUndefined();
  });
});

function expectedTvAmbianceResumeCalls(litLights: readonly string[]) {
  return [
    {
      domain: "switch",
      service: "turn_on",
      data: { entity_id: ADAPTIVE_LIGHTING_SWITCHES.tvAmbiance },
    },
    {
      domain: "adaptive_lighting",
      service: "set_manual_control",
      data: {
        entity_id: ADAPTIVE_LIGHTING_SWITCHES.tvAmbiance,
        lights: [...LIVING_ROOM_TV_LIGHTS],
        manual_control: false,
      },
    },
    {
      domain: "adaptive_lighting",
      service: "apply",
      data: {
        entity_id: ADAPTIVE_LIGHTING_SWITCHES.tvAmbiance,
        lights: [...litLights],
        turn_on_lights: false,
        adapt_brightness: true,
        adapt_color: true,
        transition: 2,
      },
    },
  ];
}

describe("Hue Sync adaptive lighting coordination", () => {
  test("pauses TV Ambiance when Hue Sync starts and resumes + applies on stop", async () => {
    const { rest, calls } = createMockRest({
      [TV_ENTERTAINMENT_SENSOR]: entity(TV_ENTERTAINMENT_SENSOR, "on"),
      "light.hue_play_gradient_lightstrip_1": entity(
        "light.hue_play_gradient_lightstrip_1",
        "on",
      ),
      "light.light_strip": entity("light.light_strip", "off"),
    });

    await handleHueLightingStateChanged(rest, {
      entityId: TV_ENTERTAINMENT_SENSOR,
      oldState: "off",
      newState: "on",
    });
    expect(calls).toEqual([
      {
        domain: "switch",
        service: "turn_off",
        data: { entity_id: ADAPTIVE_LIGHTING_SWITCHES.tvAmbiance },
      },
    ]);

    calls.length = 0;
    await handleHueLightingStateChanged(rest, {
      entityId: TV_ENTERTAINMENT_SENSOR,
      oldState: "on",
      newState: "off",
    });
    expect(calls).toEqual(
      expectedTvAmbianceResumeCalls(["light.hue_play_gradient_lightstrip_1"]),
    );
  });

  test("syncs TV Ambiance state on bridge startup/reconnect", async () => {
    const { rest, calls } = createMockRest({
      [TV_ENTERTAINMENT_SENSOR]: entity(TV_ENTERTAINMENT_SENSOR, "on"),
    });
    await syncHueSyncAdaptiveLighting(rest);
    expect(calls).toEqual([
      {
        domain: "switch",
        service: "turn_off",
        data: { entity_id: ADAPTIVE_LIGHTING_SWITCHES.tvAmbiance },
      },
    ]);
  });

  test("resumes TV Ambiance when Hue Sync recovers from unavailable to off", async () => {
    const { rest, calls } = createMockRest({
      "light.hue_play_gradient_lightstrip_1": entity(
        "light.hue_play_gradient_lightstrip_1",
        "on",
      ),
      "light.light_strip": entity("light.light_strip", "off"),
    });

    await handleHueLightingStateChanged(rest, {
      entityId: TV_ENTERTAINMENT_SENSOR,
      oldState: "unavailable",
      newState: "off",
    });

    expect(calls).toEqual(
      expectedTvAmbianceResumeCalls(["light.hue_play_gradient_lightstrip_1"]),
    );
  });

  test("preserves TV strips when Hue Sync state is indeterminate on startup or button press", async () => {
    const { rest, calls } = createMockRest({
      [TV_ENTERTAINMENT_SENSOR]: entity(TV_ENTERTAINMENT_SENSOR, "unavailable"),
      "light.signe_lamp": entity("light.signe_lamp", "off"),
      "light.hue_play_gradient_lightstrip_1": entity(
        "light.hue_play_gradient_lightstrip_1",
        "on",
      ),
    });

    await syncHueSyncAdaptiveLighting(rest);
    expect(calls).toEqual([]);

    await handleHueLightingStateChanged(rest, {
      entityId: "event.living_room_dial_button_1",
      oldState: "2026-12-22T21:59:00.000+00:00",
      newState: "2026-12-22T22:00:00.000+00:00",
      newAttributes: { event_type: "initial_press" },
    });

    expect(calls).toEqual([
      {
        domain: "adaptive_lighting",
        service: "set_manual_control",
        data: {
          entity_id: ADAPTIVE_LIGHTING_SWITCHES.indoors,
          lights: ["light.signe_lamp"],
          manual_control: false,
        },
      },
      {
        domain: "adaptive_lighting",
        service: "apply",
        data: {
          entity_id: ADAPTIVE_LIGHTING_SWITCHES.indoors,
          lights: ["light.signe_lamp"],
          turn_on_lights: true,
          adapt_brightness: true,
          adapt_color: true,
          transition: 1,
        },
      },
    ]);
  });
});

describe("Hue controllers", () => {
  test("ignores startup transitions from unavailable/unknown on event entities", async () => {
    const { rest, calls } = createMockRest({});
    await handleHueLightingStateChanged(rest, {
      entityId: "event.hue_dimmer_switch_1_button_1",
      oldState: "unavailable",
      newState: "2026-12-22T22:00:00.000+00:00",
      newAttributes: { event_type: "initial_press" },
    });
    expect(calls).toEqual([]);
  });

  test("Office dimmer switch handles adaptive on, long-press bright, dim up/down, and off", async () => {
    const { rest, calls } = createMockRest({
      "light.room_and_board_1": entity("light.room_and_board_1", "on", {
        brightness: 128,
      }),
      "light.room_and_board_2": entity("light.room_and_board_2", "on", {
        brightness: 128,
      }),
      "light.hue_color_lamp_1": entity("light.hue_color_lamp_1", "on", {
        brightness: 128,
      }),
    });

    await handleHueLightingStateChanged(rest, {
      entityId: "event.hue_dimmer_switch_1_button_1",
      oldState: "2026-12-22T21:00:00.000+00:00",
      newState: "2026-12-22T22:00:00.000+00:00",
      newAttributes: { event_type: "initial_press" },
    });
    expect(calls).toEqual([
      {
        domain: "adaptive_lighting",
        service: "set_manual_control",
        data: {
          entity_id: ADAPTIVE_LIGHTING_SWITCHES.indoors,
          lights: [...OFFICE_LIGHTS],
          manual_control: false,
        },
      },
      {
        domain: "adaptive_lighting",
        service: "apply",
        data: {
          entity_id: ADAPTIVE_LIGHTING_SWITCHES.indoors,
          lights: [...OFFICE_LIGHTS],
          turn_on_lights: true,
          adapt_brightness: true,
          adapt_color: true,
          transition: 1,
        },
      },
    ]);

    calls.length = 0;
    await handleHueLightingStateChanged(rest, {
      entityId: "event.hue_dimmer_switch_1_button_1",
      oldState: "2026-12-22T22:00:00.000+00:00",
      newState: "2026-12-22T22:00:05.000+00:00",
      newAttributes: { event_type: "long_press" },
    });
    expect(calls).toEqual([
      {
        domain: "light",
        service: "turn_on",
        data: { entity_id: [...OFFICE_LIGHTS], ...FULL_BRIGHT_PRESET },
      },
    ]);

    calls.length = 0;
    await handleHueLightingStateChanged(rest, {
      entityId: "event.hue_dimmer_switch_1_button_3",
      oldState: "2026-12-22T22:00:05.000+00:00",
      newState: "2026-12-22T22:00:06.000+00:00",
      newAttributes: { event_type: "initial_press" },
    });
    expect(calls).toEqual([
      {
        domain: "light",
        service: "turn_on",
        data: {
          entity_id: [...OFFICE_LIGHTS],
          brightness_pct: 35,
          transition: 0.3,
        },
      },
    ]);

    calls.length = 0;
    await handleHueLightingStateChanged(rest, {
      entityId: "event.hue_dimmer_switch_1_button_4",
      oldState: "2026-12-22T22:00:06.000+00:00",
      newState: "2026-12-22T22:00:10.000+00:00",
      newAttributes: { event_type: "initial_press" },
    });
    expect(calls).toEqual([
      {
        domain: "light",
        service: "turn_off",
        data: { entity_id: [...OFFICE_LIGHTS] },
      },
      {
        domain: "adaptive_lighting",
        service: "set_manual_control",
        data: {
          entity_id: ADAPTIVE_LIGHTING_SWITCHES.indoors,
          lights: [...OFFICE_LIGHTS],
          manual_control: false,
        },
      },
    ]);
  });
});

describe("Living room dial and smart buttons", () => {
  test("Living room dial respects Hue Sync and excludes offline Signe lamp and Christmas Tree", async () => {
    const { rest, calls } = createMockRest({
      [TV_ENTERTAINMENT_SENSOR]: entity(TV_ENTERTAINMENT_SENSOR, "on"),
      "light.bronze_lamp_upper": entity("light.bronze_lamp_upper", "on", {
        brightness: 204,
      }),
      "light.bronze_lamp_middle": entity("light.bronze_lamp_middle", "on", {
        brightness: 204,
      }),
      "light.bronze_lamp_lower": entity("light.bronze_lamp_lower", "on", {
        brightness: 204,
      }),
      "light.signe_lamp": entity("light.signe_lamp", "unavailable"),
      "light.hue_play_gradient_lightstrip_1": entity(
        "light.hue_play_gradient_lightstrip_1",
        "on",
        { brightness: 255 },
      ),
      "light.light_strip": entity("light.light_strip", "on", {
        brightness: 255,
      }),
    });

    const reachableBronze = LIVING_ROOM_AMBIENT_LIGHTS.slice(0, 3);
    await handleHueLightingStateChanged(rest, {
      entityId: "event.living_room_dial_button_2",
      oldState: "2026-12-22T21:00:00.000+00:00",
      newState: "2026-12-22T22:00:00.000+00:00",
      newAttributes: { event_type: "initial_press" },
    });
    expect(calls).toEqual([
      {
        domain: "light",
        service: "turn_on",
        data: { entity_id: [...reachableBronze], ...COZY_DIM_PRESET },
      },
    ]);

    calls.length = 0;
    await handleHueLightingStateChanged(rest, {
      entityId: "event.living_room_dial_relative_rotary",
      oldState: "2026-12-22T22:00:00.000+00:00",
      newState: "2026-12-22T22:00:01.000+00:00",
      newAttributes: { event_type: "counter_clock_wise", steps: 45 },
    });
    expect(calls).toEqual([
      {
        domain: "light",
        service: "turn_on",
        data: {
          entity_id: [...reachableBronze],
          brightness_pct: 65,
          transition: 0.3,
        },
      },
    ]);
  });

  test("Bedroom smart button toggles lamps and long-press toggles sleep mode", async () => {
    const { rest, calls } = createMockRest({
      "light.bludot_bender_lamp": entity("light.bludot_bender_lamp", "off"),
      "light.room_and_board_table_lamp": entity(
        "light.room_and_board_table_lamp",
        "off",
      ),
    });

    await handleHueLightingStateChanged(rest, {
      entityId: "event.hue_smart_button_1_button_1",
      oldState: "2026-12-22T21:00:00.000+00:00",
      newState: "2026-12-22T22:00:00.000+00:00",
      newAttributes: { event_type: "short_release" },
    });
    expect(calls[1]).toEqual({
      domain: "adaptive_lighting",
      service: "apply",
      data: {
        entity_id: ADAPTIVE_LIGHTING_SWITCHES.bedroom,
        lights: [...BEDROOM_LIGHTS],
        turn_on_lights: true,
        adapt_brightness: true,
        adapt_color: true,
        transition: 1,
      },
    });

    calls.length = 0;
    await handleHueLightingStateChanged(rest, {
      entityId: "event.hue_smart_button_1_button_1",
      oldState: "2026-12-22T22:00:00.000+00:00",
      newState: "2026-12-22T22:00:05.000+00:00",
      newAttributes: { event_type: "long_press" },
    });
    expect(calls).toEqual([
      {
        domain: "switch",
        service: "toggle",
        data: { entity_id: ADAPTIVE_LIGHTING_SLEEP_SWITCHES.bedroom },
      },
    ]);
  });
});

function press(entityId: string, eventType: string) {
  return {
    entityId,
    oldState: "2026-12-22T21:00:00.000+00:00",
    newState: "2026-12-22T22:00:00.000+00:00",
    newAttributes: { event_type: eventType },
  };
}

describe("Hue press timing", () => {
  test.each([
    "event.hue_dimmer_switch_1_button_1",
    "event.hue_dimmer_switch_1_button_4",
    "event.hue_smart_button_3_button_1",
  ])("%s acts once, on press rather than release", async (entityId) => {
    const { rest, calls } = createMockRest({
      "light.room_and_board_1": entity("light.room_and_board_1", "on"),
    });
    await handleHueLightingStateChanged(rest, press(entityId, "initial_press"));
    expect(calls).toHaveLength(2);
    await handleHueLightingStateChanged(rest, press(entityId, "short_release"));
    expect(calls).toHaveLength(2);
  });

  test.each([
    "event.bedroom_wall_switch_button_4",
    "event.bedroom_switch_button_4",
  ])("%s turns off on press and a hold adds nothing", async (entityId) => {
    const { rest, calls } = createMockRest({
      "light.bludot_bender_lamp": entity("light.bludot_bender_lamp", "on"),
    });
    for (const eventType of ["initial_press", "long_press", "short_release"]) {
      await handleHueLightingStateChanged(rest, press(entityId, eventType));
      expect(calls.map((call) => call.service)).toEqual([
        "turn_off",
        "set_manual_control",
      ]);
    }
  });

  test("Smart Button 1 waits for release so a hold only toggles sleep", async () => {
    const entityId = "event.hue_smart_button_1_button_1";
    const { rest, calls } = createMockRest({
      "light.bludot_bender_lamp": entity("light.bludot_bender_lamp", "on"),
    });
    await handleHueLightingStateChanged(rest, press(entityId, "initial_press"));
    expect(calls).toEqual([]);
    await handleHueLightingStateChanged(rest, press(entityId, "long_press"));
    expect(calls.map((call) => call.service)).toEqual(["toggle"]);
  });

  test("a hold arriving with its press still ends at full brightness", async () => {
    const { rest, calls } = createMockRest({
      "light.room_and_board_1": entity("light.room_and_board_1", "on"),
    });
    const button = "event.hue_dimmer_switch_1_button_1";
    await Promise.all([
      handleHueLightingStateChanged(rest, press(button, "initial_press")),
      handleHueLightingStateChanged(rest, press(button, "long_press")),
    ]);
    expect(calls.map((call) => call.service)).toEqual([
      "set_manual_control",
      "apply",
      "turn_on",
    ]);
  });

  test("a failed press does not block the room's next press", async () => {
    const { rest, calls } = createMockRest({
      "light.room_and_board_1": entity("light.room_and_board_1", "on"),
    });
    rest.callService.mockRejectedValueOnce(new Error("HA unavailable"));
    const off = press("event.hue_dimmer_switch_1_button_4", "initial_press");
    await expect(handleHueLightingStateChanged(rest, off)).rejects.toThrow(
      "HA unavailable",
    );
    await handleHueLightingStateChanged(rest, off);
    expect(calls).toHaveLength(2);
  });
});
