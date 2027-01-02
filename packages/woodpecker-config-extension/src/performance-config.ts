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
  createSource: typeof createFlagConfigSource = createFlagConfigSource,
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
      flag: createSource({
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

async function failClosedWoodpeckerFlagConfig(
  flag: WoodpeckerBooleanFlagKey,
  targetingKey: string,
  unavailableWarning: string,
  createSource: typeof createFlagConfigSource = createFlagConfigSource,
) {
  const resolver = defineConfig({
    definition: {
      enabled: booleanFlag(flag),
    },
    sources: {
      flag: createSource({
        targetingKey,
        attributes: { stage: "prod" },
        kinds: { enabled: "boolean" },
        requireFreshSnapshot: true,
      }),
    },
    hooks: {
      onSourceError: () => {
        console.warn(unavailableWarning);
      },
    },
  });
  const resolved = await resolver.get("enabled");
  return resolved.source === "flag" ? resolved : { ...resolved, value: false };
}

async function failClosedWoodpeckerFlagEnabled(
  read: () => Promise<{ readonly value: boolean }>,
  failureWarning: string,
): Promise<boolean> {
  try {
    const result = await read();
    return result.value;
  } catch (error) {
    console.warn(failureWarning, error);
    return false;
  }
}

/**
 * Controls Merge-Train-First PR skip (`FM-1088`): skips heavy per-PR Woodpecker
 * verification for trusted ready PRs so full verification runs once per
 * coalesced Merge Train on `merge-train/*`. Fails closed (`false`) if Flags is
 * stale, unreachable, or returns a non-boolean value, so PR verification still
 * runs during a Flags outage.
 */
export async function mergeTrainFirstConfig(
  createSource: typeof createFlagConfigSource = createFlagConfigSource,
) {
  return failClosedWoodpeckerFlagConfig(
    "woodpecker-merge-train-first-enabled",
    "woodpecker-merge-train-first",
    "Merge-train-first flag unavailable; running full PR verification",
    createSource,
  );
}

export async function mergeTrainFirstEnabled(
  createSource: typeof createFlagConfigSource = createFlagConfigSource,
): Promise<boolean> {
  return failClosedWoodpeckerFlagEnabled(
    () => mergeTrainFirstConfig(createSource),
    "Merge-train-first flag evaluation failed; running full PR verification",
  );
}

/**
 * Controls pre-merge affected Playwright browser partitions on `merge-train/*`
 * (`EXP-214`). Fails closed (`false`) if Flags is stale, unreachable, or
 * returns a non-boolean value.
 */
export async function mergeTrainBrowserGateConfig(
  createSource: typeof createFlagConfigSource = createFlagConfigSource,
) {
  return failClosedWoodpeckerFlagConfig(
    "woodpecker-merge-train-browser-gate-enabled",
    "woodpecker-merge-train-browser-gate",
    "Merge-train browser gate flag unavailable; falling back to ci-playwright-only selection",
    createSource,
  );
}

export async function mergeTrainBrowserGateEnabled(
  createSource: typeof createFlagConfigSource = createFlagConfigSource,
): Promise<boolean> {
  return failClosedWoodpeckerFlagEnabled(
    () => mergeTrainBrowserGateConfig(createSource),
    "Merge-train browser gate flag evaluation failed; falling back to ci-playwright-only selection",
  );
}

/**
 * Controls pre-merge affected Docker/AOT image smoke builds on `merge-train/*`
 * (`EXP-214`). Fails closed (`false`) if Flags is stale, unreachable, or
 * returns a non-boolean value.
 */
export async function mergeTrainImageSmokeConfig(
  createSource: typeof createFlagConfigSource = createFlagConfigSource,
) {
  return failClosedWoodpeckerFlagConfig(
    "woodpecker-merge-train-image-smoke-enabled",
    "woodpecker-merge-train-image-smoke",
    "Merge-train image smoke flag unavailable; skipping pre-merge image smoke",
    createSource,
  );
}

export async function mergeTrainImageSmokeEnabled(
  createSource: typeof createFlagConfigSource = createFlagConfigSource,
): Promise<boolean> {
  return failClosedWoodpeckerFlagEnabled(
    () => mergeTrainImageSmokeConfig(createSource),
    "Merge-train image smoke flag evaluation failed; skipping pre-merge image smoke",
  );
}
