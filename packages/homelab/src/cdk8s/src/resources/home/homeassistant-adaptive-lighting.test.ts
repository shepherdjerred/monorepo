import path from "node:path";
import { describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

const AdaptiveLightingEntrySchema = z.object({
  name: z.string(),
  lights: z.array(z.string()).min(1),
  min_brightness: z.number().min(10).max(100),
  max_brightness: z.number().min(10).max(100),
  brightness_mode: z.enum(["default", "linear", "tanh"]),
  take_over_control: z.boolean(),
  take_over_control_mode: z.enum(["pause_all", "pause_changed"]),
  autoreset_control_seconds: z.number().int().positive(),
});

const ConfigurationSchema = z.object({
  adaptive_lighting: z.array(AdaptiveLightingEntrySchema),
});

const FORBIDDEN_ADAPTIVE_ENTITIES = new Set([
  // Groups must never be listed alongside their member bulbs.
  "light.bedroom",
  "light.office",
  "light.guest_room",
  "light.living_room",
  "light.bronze_lamp_2",
  "light.r_b_lamp",
  // Seasonal tree is owned by reconcileChristmasTree.
  "light.festavia_string_lights_1",
  "light.christmas_tree",
]);

describe("Home Assistant Adaptive Lighting config", () => {
  test("declares disjoint bulb-only instances with Hue Sync isolation and auto-reset", async () => {
    const configPath = path.join(
      import.meta.dir,
      "../../../config/homeassistant/configuration.yaml",
    );
    const parsed = ConfigurationSchema.parse(
      parseYaml(await Bun.file(configPath).text(), {
        customTags: [{ tag: "!include", resolve: (value: string) => value }],
      }),
    );

    expect(parsed.adaptive_lighting.map((entry) => entry.name)).toEqual([
      "Indoors",
      "TV Ambiance",
      "Bedroom",
    ]);

    const seenLights = new Set<string>();
    for (const entry of parsed.adaptive_lighting) {
      expect(entry.brightness_mode).toBe("tanh");
      expect(entry.take_over_control).toBe(true);
      expect(entry.take_over_control_mode).toBe("pause_changed");
      expect(entry.autoreset_control_seconds).toBeGreaterThanOrEqual(3600);
      for (const light of entry.lights) {
        expect(
          FORBIDDEN_ADAPTIVE_ENTITIES.has(light),
          `forbidden group/seasonal entity ${light} in ${entry.name}`,
        ).toBe(false);
        expect(
          seenLights.has(light),
          `duplicate light ${light} across adaptive_lighting instances`,
        ).toBe(false);
        seenLights.add(light);
      }
    }

    const tv = parsed.adaptive_lighting.find(
      (entry) => entry.name === "TV Ambiance",
    );
    expect(tv?.lights).toEqual([
      "light.hue_play_gradient_lightstrip_1",
      "light.light_strip",
    ]);
  });
});
