export const CHRISTMAS_TREE_LIGHT = "light.festavia_string_lights_1" as const;

export const CHRISTMAS_TREE_SCENES = [
  "scene.christmas_tree_jolly",
  "scene.christmas_tree_nutcracker",
  "scene.christmas_tree_under_the_tree",
] as const;

export type ChristmasTreeScene = (typeof CHRISTMAS_TREE_SCENES)[number];

/** Matches Hue's Bright warm-white preset without turning on other Living Room lights. */
export const CHRISTMAS_TREE_BRIGHT_PRESET = {
  brightness: 255,
  color_temp_kelvin: 2732,
} as const;

export type ChristmasTreeTrigger = "presence" | "light_off" | "sync";

export const CHRISTMAS_TREE_LIGHT_OFF_SETTLE_SECONDS = 2;
export const RECONCILE_CHRISTMAS_TREE_WORKFLOW_ID =
  "reconcile-christmas-tree" as const;
export const CHRISTMAS_TREE_TRIGGER_SIGNAL = "christmasTreeTrigger" as const;
