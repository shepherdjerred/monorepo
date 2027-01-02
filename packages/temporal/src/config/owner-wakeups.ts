import { defineConfig } from "@shepherdjerred/config";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import { managedBooleanDefault } from "@shepherdjerred/feature-flags/managed-flag-inventory.ts";
import { z } from "zod/v4";

export const TEMPORAL_OWNER_WAKEUP_FLAG = "temporal-owner-wakeup-enabled";

/** Resolve per activity so owner wakeup emission can be disabled without restart. */
export async function temporalOwnerWakeupConfig(
  createSource: typeof createFlagConfigSource = createFlagConfigSource,
) {
  const resolver = defineConfig({
    definition: {
      enabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: managedBooleanDefault(TEMPORAL_OWNER_WAKEUP_FLAG, "prod"),
        names: { flag: TEMPORAL_OWNER_WAKEUP_FLAG },
      },
    } as const,
    sources: {
      flag: createSource({
        targetingKey: "temporal-owner-wakeups",
        attributes: { stage: "prod" },
        kinds: { enabled: "boolean" },
      }),
    },
    hooks: {
      onSourceError: (key, source, message) => {
        console.warn(
          JSON.stringify({
            component: "config.owner-wakeups",
            msg: "Owner wakeup configuration source failed",
            key,
            source,
            error: message,
          }),
        );
      },
    },
  });
  return resolver.get("enabled");
}

export async function temporalOwnerWakeupEnabled(
  createSource: typeof createFlagConfigSource = createFlagConfigSource,
): Promise<boolean> {
  const resolved = await temporalOwnerWakeupConfig(createSource);
  return resolved.value;
}
