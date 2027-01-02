import { defineConfig } from "@shepherdjerred/config";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import { managedBooleanDefault } from "@shepherdjerred/feature-flags/managed-flag-inventory.ts";
import { z } from "zod";

const FLAG = "the-storm-seasonal-announcements-enabled";

export async function stormSeasonalAnnouncementsEnabled(
  createSource: typeof createFlagConfigSource = createFlagConfigSource,
): Promise<boolean> {
  const availability = { value: true };
  const unavailable = () => {
    availability.value = false;
  };
  const resolver = defineConfig({
    definition: {
      enabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: managedBooleanDefault(FLAG),
        names: { flag: FLAG },
      },
    } as const,
    sources: {
      flag: createSource({
        targetingKey: "the-storm-seasonal-calendar",
        attributes: { environment: "prod" },
        kinds: { enabled: "boolean" },
        requireFreshSnapshot: true,
        onUnavailable: unavailable,
      }),
    },
    hooks: { onSourceError: unavailable },
  });
  const enabled = await resolver.get("enabled");
  return availability.value && enabled.value;
}
