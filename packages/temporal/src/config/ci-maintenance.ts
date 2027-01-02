import { defineConfig } from "@shepherdjerred/config";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import { z } from "zod";

/**
 * A maintenance flag as Flags answered it. `unknown` means the Flags source
 * failed, so the code default answered; it is never read as "off" by a
 * monitor, which would resolve an alert during a Flags outage.
 */
export type MaintenanceFlagState = "on" | "off" | "unknown";

export async function ciMaintenanceEnabled(
  createSource: typeof createFlagConfigSource = createFlagConfigSource,
) {
  return maintenanceFlag("ci-maintenance-dispatch-enabled", createSource);
}

export async function ciMaintenanceDispatchState(
  createSource: typeof createFlagConfigSource = createFlagConfigSource,
) {
  return maintenanceFlagState("ci-maintenance-dispatch-enabled", createSource);
}

export async function ciWorkspaceSeedRefreshEnabled(
  createSource: typeof createFlagConfigSource = createFlagConfigSource,
) {
  return maintenanceFlag("ci-workspace-seed-refresh-enabled", createSource);
}

export async function ciWorkspaceGoldenRefreshEnabled(
  createSource: typeof createFlagConfigSource = createFlagConfigSource,
) {
  return maintenanceFlag("ci-workspace-golden-refresh-enabled", createSource);
}

export async function ciWorkspaceGoldenRefreshState(
  createSource: typeof createFlagConfigSource = createFlagConfigSource,
) {
  return maintenanceFlagState(
    "ci-workspace-golden-refresh-enabled",
    createSource,
  );
}

/**
 * Enables the RAM golden seed before Woodpecker routes workspaces to the pool.
 * The production inventory keeps this switch on while Woodpecker's separate
 * routing switch is on.
 */
export async function ciWorkspaceGoldenRamEnabled(
  createSource: typeof createFlagConfigSource = createFlagConfigSource,
) {
  return maintenanceFlag("ci-workspace-golden-ram-enabled", createSource);
}

/** Dispatch fails closed: an unavailable Flags source disables maintenance. */
async function maintenanceFlag(
  flag: string,
  createSource: typeof createFlagConfigSource,
) {
  return (await maintenanceFlagState(flag, createSource)) === "on";
}

async function maintenanceFlagState(
  flag: string,
  createSource: typeof createFlagConfigSource,
): Promise<MaintenanceFlagState> {
  const source = { failed: false };
  const resolver = defineConfig({
    definition: {
      enabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: false,
        names: { flag },
      },
    } as const,
    sources: {
      flag: createSource({
        targetingKey: "ci-maintenance-prod",
        attributes: { environment: "prod", stage: "prod" },
        kinds: { enabled: "boolean" },
        requireFreshSnapshot: true,
      }),
    },
    hooks: {
      onSourceError: () => {
        source.failed = true;
        console.warn("CI maintenance flag unavailable; dispatch disabled");
      },
    },
  });
  const result = await resolver.get("enabled");
  if (source.failed && result.source !== "flag") return "unknown";
  return result.value ? "on" : "off";
}
