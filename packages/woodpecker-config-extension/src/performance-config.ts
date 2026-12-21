import { defineConfig } from "@shepherdjerred/config";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import { managedBooleanDefault } from "@shepherdjerred/feature-flags/managed-flag-inventory.ts";
import type { WoodpeckerBooleanFlagKey } from "@shepherdjerred/feature-flags/managed-flag-keys.generated.ts";
import { z } from "zod";

const booleanFlag = (flag: WoodpeckerBooleanFlagKey) => ({
  schema: z.boolean(),
  sources: ["flag", "default"] as const,
  default: managedBooleanDefault(flag),
  names: { flag },
});
export const DISABLED_PERFORMANCE = {
  incremental: false,
  prepared: false,
  gradle: false,
  grouping: false,
  copyfile: false,
  scratch: false,
  miseInstalls: false,
  /** Route the workspace-heavy steps to the RAM workspace agents (routing.ts). */
  ramWorkspace: false,
};
export type PerformanceOptions = typeof DISABLED_PERFORMANCE;

export async function performanceConfig(
  branch: string,
): Promise<PerformanceOptions> {
  const resolver = defineConfig({
    definition: {
      incremental: booleanFlag("woodpecker-source-incremental-enabled"),
      prepared: booleanFlag("woodpecker-prepared-workspace-enabled"),
      gradle: booleanFlag("woodpecker-gradle-seed-enabled"),
      grouping: booleanFlag("woodpecker-small-check-grouping-enabled"),
      copyfile: booleanFlag("woodpecker-bun-copyfile-enabled"),
      scratch: booleanFlag("woodpecker-ram-scratch-enabled"),
      miseInstalls: booleanFlag("woodpecker-mise-shared-installs-enabled"),
      ramWorkspace: booleanFlag("woodpecker-ram-workspace-enabled"),
    },
    sources: {
      flag: createFlagConfigSource({
        targetingKey: branch,
        attributes: {
          stage: branch.startsWith("ci-canary/") ? "beta" : "prod",
        },
        kinds: {
          incremental: "boolean",
          prepared: "boolean",
          gradle: "boolean",
          grouping: "boolean",
          copyfile: "boolean",
          scratch: "boolean",
          miseInstalls: "boolean",
          ramWorkspace: "boolean",
        },
        requireFreshSnapshot: true,
      }),
    },
    hooks: {
      onSourceError: () => {
        console.warn(
          "CI performance flag unavailable; using declared defaults",
        );
      },
    },
  });
  const [
    incremental,
    prepared,
    gradle,
    grouping,
    copyfile,
    scratch,
    miseInstalls,
    ramWorkspace,
  ] = await Promise.all([
    resolver.get("incremental"),
    resolver.get("prepared"),
    resolver.get("gradle"),
    resolver.get("grouping"),
    resolver.get("copyfile"),
    resolver.get("scratch"),
    resolver.get("miseInstalls"),
    resolver.get("ramWorkspace"),
  ]);
  return {
    incremental: incremental.value,
    prepared: prepared.value,
    gradle: gradle.value,
    grouping: grouping.value,
    copyfile: copyfile.value,
    scratch: scratch.value,
    miseInstalls: miseInstalls.value,
    ramWorkspace: ramWorkspace.value,
  };
}

/**
 * Controls Merge-Train-First PR skip (`FM-1088`): skips heavy per-PR Woodpecker
 * verification for trusted ready PRs so full verification runs once per
 * coalesced Merge Train on `merge-train/*`. Fails closed (`false`) if Flags is
 * stale, unreachable, or returns a non-boolean value, so PR verification still
 * runs during a Flags outage.
 */
export async function mergeTrainFirstConfig() {
  const resolver = defineConfig({
    definition: {
      enabled: booleanFlag("woodpecker-merge-train-first-enabled"),
    },
    sources: {
      flag: createFlagConfigSource({
        targetingKey: "woodpecker-merge-train-first",
        attributes: { stage: "prod" },
        kinds: { enabled: "boolean" },
        requireFreshSnapshot: true,
      }),
    },
    hooks: {
      onSourceError: () => {
        console.warn(
          "Merge-train-first flag unavailable; running full PR verification",
        );
      },
    },
  });
  const resolved = await resolver.get("enabled");
  return resolved.source === "flag" ? resolved : { ...resolved, value: false };
}

export async function mergeTrainFirstEnabled(): Promise<boolean> {
  try {
    const result = await mergeTrainFirstConfig();
    return result.value;
  } catch (error) {
    console.warn(
      "Merge-train-first flag evaluation failed; running full PR verification",
      error,
    );
    return false;
  }
}
