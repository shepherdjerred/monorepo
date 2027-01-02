import { defineConfig } from "@shepherdjerred/config";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import { z } from "zod";
import type { WoodpeckerBooleanFlagKey } from "@shepherdjerred/feature-flags/managed-flag-keys.generated.ts";

export async function deliveryPublicationEnabled(
  branch: string,
  createSource: typeof createFlagConfigSource = createFlagConfigSource,
): Promise<boolean> {
  return deliveryFlagConfig(
    branch,
    "woodpecker-delivery-publication-enabled",
    "prod",
    createSource,
  ).value("enabled");
}

function deliveryFlagConfig(
  branch: string,
  flag: WoodpeckerBooleanFlagKey,
  stage: string,
  createSource: typeof createFlagConfigSource,
) {
  const config = defineConfig({
    definition: {
      enabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: false,
        names: { flag },
      },
    },
    sources: {
      flag: createSource({
        targetingKey: branch,
        attributes: { stage },
        kinds: { enabled: "boolean" },
        requireFreshSnapshot: true,
      }),
    },
  });
  return config;
}
