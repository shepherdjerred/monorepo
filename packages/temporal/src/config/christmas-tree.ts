import { defineConfig } from "@shepherdjerred/config";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import { managedBooleanDefault } from "@shepherdjerred/feature-flags/managed-flag-inventory.ts";
import { z } from "zod/v4";

const CHRISTMAS_TREE_FLAG = "home-christmas-tree-enabled" as const;

export type ChristmasTreeConfigResult = {
  readonly enabled: boolean;
  readonly source: string;
  readonly sourceAvailable: boolean;
};

/** Resolve whether the seasonal Christmas tree automation is enabled. */
export async function christmasTreeConfig(
  createSource: typeof createFlagConfigSource = createFlagConfigSource,
): Promise<ChristmasTreeConfigResult> {
  let sourceAvailable = true;
  const unavailable = () => {
    sourceAvailable = false;
  };
  const resolver = defineConfig({
    definition: {
      enabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: managedBooleanDefault(CHRISTMAS_TREE_FLAG),
        names: { flag: CHRISTMAS_TREE_FLAG },
      },
    } as const,
    sources: {
      flag: createSource({
        targetingKey: "temporal-home-christmas-tree",
        kinds: { enabled: "boolean" },
        requireFreshSnapshot: true,
        onUnavailable: unavailable,
      }),
    },
    hooks: {
      onSourceError: (key, source) => {
        unavailable();
        console.warn(
          JSON.stringify({
            component: "config.christmas-tree",
            msg: "Christmas tree configuration source failed",
            key,
            source,
          }),
        );
      },
    },
  });
  const result = await resolver.get("enabled");
  return {
    enabled: result.value,
    source: result.source,
    sourceAvailable,
  };
}
