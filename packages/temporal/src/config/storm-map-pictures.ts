import { defineConfig } from "@shepherdjerred/config";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import { managedBooleanDefault } from "@shepherdjerred/feature-flags/managed-flag-inventory.ts";
import { z } from "zod";

const FLAG = "storm-map-pictures-enabled";

/**
 * Whether the daily map job may read tiles from the Minecraft server. Without
 * a fresh answer it stays off for the day: an operator may have turned it off
 * to spare the server, and yesterday's pictures are still good.
 */
export async function stormMapPicturesEnabled(
  createSource: typeof createFlagConfigSource = createFlagConfigSource,
): Promise<boolean> {
  const flags = { available: true };
  const unavailable = () => {
    flags.available = false;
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
        targetingKey: "storm-map-pictures",
        attributes: { environment: "prod" },
        kinds: { enabled: "boolean" },
        requireFreshSnapshot: true,
        onUnavailable: unavailable,
      }),
    },
    hooks: { onSourceError: unavailable },
  });
  const enabled = await resolver.get("enabled");
  return flags.available && enabled.value;
}

/** The bootstrap address and credential for Storm Stats' internal listener. */
export function stormStatsIngestEnv() {
  return {
    STORM_STATS_INGEST_URL: Bun.env["STORM_STATS_INGEST_URL"],
    STORM_STATS_INGEST_TOKEN: Bun.env["STORM_STATS_INGEST_TOKEN"],
  };
}
