export const TV_ENTERTAINMENT_SENSOR =
  "binary_sensor.tv_entertainment_configuration" as const;

export const ADAPTIVE_LIGHTING_SWITCHES = {
  indoors: "switch.adaptive_lighting_indoors",
  tvAmbiance: "switch.adaptive_lighting_tv_ambiance",
  bedroom: "switch.adaptive_lighting_bedroom",
} as const;

export const ADAPTIVE_LIGHTING_SLEEP_SWITCHES = {
  bedroom: "switch.adaptive_lighting_bedroom_sleep_mode",
} as const;

export const LIVING_ROOM_AMBIENT_LIGHTS = [
  "light.bronze_lamp_upper",
  "light.bronze_lamp_middle",
  "light.bronze_lamp_lower",
  "light.signe_lamp",
] as const;

export const LIVING_ROOM_TV_LIGHTS = [
  "light.hue_play_gradient_lightstrip_1",
  "light.light_strip",
] as const;

export const OFFICE_LIGHTS = [
  "light.room_and_board_1",
  "light.room_and_board_2",
  "light.hue_color_lamp_1",
] as const;

export const BEDROOM_LIGHTS = [
  "light.bludot_bender_lamp",
  "light.room_and_board_table_lamp",
] as const;

export const GUEST_BEDROOM_LIGHTS = ["light.bludot_stilt_lamp"] as const;

export type HueRoom = "living_room" | "office" | "bedroom" | "guest_bedroom";

export type HueButtonAction =
  | { readonly kind: "adaptive_on"; readonly room: HueRoom }
  | { readonly kind: "dim_up"; readonly room: HueRoom }
  | { readonly kind: "dim_down"; readonly room: HueRoom }
  | { readonly kind: "off"; readonly room: HueRoom }
  | { readonly kind: "toggle"; readonly room: HueRoom }
  | { readonly kind: "cozy_dim"; readonly room: HueRoom }
  | { readonly kind: "full_bright"; readonly room: HueRoom }
  | { readonly kind: "rotary"; readonly room: HueRoom };

export const HUE_EVENT_ACTIONS: Readonly<Record<string, HueButtonAction>> = {
  // Office dimmer switch
  "event.hue_dimmer_switch_1_button_1": { kind: "adaptive_on", room: "office" },
  "event.hue_dimmer_switch_1_button_2": { kind: "dim_up", room: "office" },
  "event.hue_dimmer_switch_1_button_3": { kind: "dim_down", room: "office" },
  "event.hue_dimmer_switch_1_button_4": { kind: "off", room: "office" },

  // Bedroom wall dimmer switch
  "event.bedroom_wall_switch_button_1": {
    kind: "adaptive_on",
    room: "bedroom",
  },
  "event.bedroom_wall_switch_button_2": { kind: "dim_up", room: "bedroom" },
  "event.bedroom_wall_switch_button_3": { kind: "dim_down", room: "bedroom" },
  "event.bedroom_wall_switch_button_4": { kind: "off", room: "bedroom" },

  // Bedroom bedside dimmer switch
  "event.bedroom_switch_button_1": { kind: "adaptive_on", room: "bedroom" },
  "event.bedroom_switch_button_2": { kind: "dim_up", room: "bedroom" },
  "event.bedroom_switch_button_3": { kind: "dim_down", room: "bedroom" },
  "event.bedroom_switch_button_4": { kind: "off", room: "bedroom" },

  // Guest bedroom dimmer switch
  "event.hue_dimmer_switch_2_button_1": {
    kind: "adaptive_on",
    room: "guest_bedroom",
  },
  "event.hue_dimmer_switch_2_button_2": {
    kind: "dim_up",
    room: "guest_bedroom",
  },
  "event.hue_dimmer_switch_2_button_3": {
    kind: "dim_down",
    room: "guest_bedroom",
  },
  "event.hue_dimmer_switch_2_button_4": { kind: "off", room: "guest_bedroom" },

  // Living room Tap Dial (4 buttons + rotary ring)
  "event.living_room_dial_button_1": {
    kind: "adaptive_on",
    room: "living_room",
  },
  "event.living_room_dial_button_2": {
    kind: "cozy_dim",
    room: "living_room",
  },
  "event.living_room_dial_button_3": {
    kind: "full_bright",
    room: "living_room",
  },
  "event.living_room_dial_button_4": { kind: "off", room: "living_room" },
  "event.living_room_dial_relative_rotary": {
    kind: "rotary",
    room: "living_room",
  },

  // Hue smart buttons (verified via HA logbook: 1 = Bedroom, 2 = Living Room, 3 = Office)
  "event.hue_smart_button_1_button_1": { kind: "toggle", room: "bedroom" },
  "event.hue_smart_button_2_button_1": { kind: "toggle", room: "living_room" },
  "event.hue_smart_button_3_button_1": { kind: "toggle", room: "office" },
};

export const DIM_STEP_PCT = 15;
export const MIN_MANUAL_BRIGHTNESS_PCT = 5;
export const MAX_BRIGHTNESS_PCT = 100;

export const COZY_DIM_PRESET = {
  brightness_pct: 25,
  color_temp_kelvin: 2400,
  transition: 1,
} as const;

export const FULL_BRIGHT_PRESET = {
  brightness_pct: 100,
  color_temp_kelvin: 4000,
  transition: 1,
} as const;

export type AdaptiveLightGroup = {
  readonly adaptiveSwitch: string;
  readonly lights: readonly string[];
};

export function roomAdaptiveGroups(
  room: HueRoom,
  hueSyncActive: boolean,
): AdaptiveLightGroup[] {
  switch (room) {
    case "living_room": {
      const groups: AdaptiveLightGroup[] = [
        {
          adaptiveSwitch: ADAPTIVE_LIGHTING_SWITCHES.indoors,
          lights: LIVING_ROOM_AMBIENT_LIGHTS,
        },
      ];
      if (!hueSyncActive) {
        groups.push({
          adaptiveSwitch: ADAPTIVE_LIGHTING_SWITCHES.tvAmbiance,
          lights: LIVING_ROOM_TV_LIGHTS,
        });
      }
      return groups;
    }
    case "office":
      return [
        {
          adaptiveSwitch: ADAPTIVE_LIGHTING_SWITCHES.indoors,
          lights: OFFICE_LIGHTS,
        },
      ];
    case "bedroom":
      return [
        {
          adaptiveSwitch: ADAPTIVE_LIGHTING_SWITCHES.bedroom,
          lights: BEDROOM_LIGHTS,
        },
      ];
    case "guest_bedroom":
      return [
        {
          adaptiveSwitch: ADAPTIVE_LIGHTING_SWITCHES.indoors,
          lights: GUEST_BEDROOM_LIGHTS,
        },
      ];
  }
}

/**
 * Scales a Hue Tap Dial relative rotary event (`steps` is typically 15 for one
 * detent or 45+ for a brisk turn) into a bounded brightness delta in percent.
 */
export function rotaryBrightnessDelta(
  eventType: string,
  steps: number | undefined,
): number | undefined {
  if (eventType !== "clock_wise" && eventType !== "counter_clock_wise") {
    return undefined;
  }
  const rawMagnitude =
    steps !== undefined && Number.isFinite(steps) && steps > 0
      ? Math.round(steps / 3)
      : 10;
  const magnitude = Math.min(Math.max(rawMagnitude, 5), 30);
  return eventType === "clock_wise" ? magnitude : -magnitude;
}

export function clampBrightnessPct(value: number): number {
  return Math.min(
    Math.max(Math.round(value), MIN_MANUAL_BRIGHTNESS_PCT),
    MAX_BRIGHTNESS_PCT,
  );
}
