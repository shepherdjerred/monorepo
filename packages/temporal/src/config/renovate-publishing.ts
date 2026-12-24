import { defineConfig } from "@shepherdjerred/config";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import { managedBooleanDefault } from "@shepherdjerred/feature-flags/managed-flag-inventory.ts";
import { z } from "zod/v4";
import { resolveCurrentRemediationStage } from "./report-remediation.ts";

export const RENOVATE_PUBLISHING_FLAG = "temporal-renovate-publishing-enabled";
export const RENOVATE_AUTO_MERGE_FLAG = "temporal-renovate-auto-merge-enabled";

export async function renovatePublishingEnabled(): Promise<boolean> {
  return await renovateFlagEnabled(RENOVATE_PUBLISHING_FLAG);
}

export async function renovateAutoMergeEnabled(): Promise<boolean> {
  return await renovateFlagEnabled(RENOVATE_AUTO_MERGE_FLAG);
}

async function renovateFlagEnabled(
  flag: Parameters<typeof managedBooleanDefault>[0],
): Promise<boolean> {
  const stage = resolveCurrentRemediationStage();
  if (stage !== "prod") return false;
  const resolver = defineConfig({
    definition: {
      enabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: managedBooleanDefault(flag, "prod"),
        names: { flag },
      },
    },
    sources: {
      flag: createFlagConfigSource({
        targetingKey: "temporal-renovate-publishing-prod",
        attributes: { stage },
        kinds: { enabled: "boolean" },
        requireFreshSnapshot: true,
      }),
    },
  });
  const resolved = await resolver.get("enabled");
  return resolved.source === "flag" && resolved.value;
}
