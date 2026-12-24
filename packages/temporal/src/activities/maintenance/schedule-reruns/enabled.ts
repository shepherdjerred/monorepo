import { defineConfig } from "@shepherdjerred/config";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import { z } from "zod";

/** Off by default, and off whenever the Flags source cannot answer. */
export async function scheduleRerunsEnabled(): Promise<boolean> {
  const resolver = defineConfig({
    definition: {
      enabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: false,
        names: { flag: "temporal-schedule-reruns-enabled" },
      },
    } as const,
    sources: {
      flag: createFlagConfigSource({
        targetingKey: "temporal-schedule-reruns-prod",
        attributes: { environment: "prod", stage: "prod" },
        kinds: { enabled: "boolean" },
        requireFreshSnapshot: true,
      }),
    },
    hooks: {
      onSourceError: () => {
        console.warn("Schedule reruns flag unavailable; no reruns will start");
      },
    },
  });
  const result = await resolver.get("enabled");
  return result.value;
}
