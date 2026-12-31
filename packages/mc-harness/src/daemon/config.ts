import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { defineConfig } from "@shepherdjerred/config";
import { createEnvSource } from "@shepherdjerred/config/sources/env.ts";
import { createFileSource } from "@shepherdjerred/config/sources/file.ts";
import { BoxSchema, BRIDGE_LIMITS } from "#protocol/bridge.ts";
import { DEFAULT_KUBE_CONTEXT } from "#protocol/cluster.ts";
import type { LiveGuardConfig } from "#src/live/guard.ts";
import type { ProtectedRegion } from "#src/live/guard-proximity.ts";

const BooleanSettingSchema = z.union([z.boolean(), z.stringbool()]);
const WorldListSchema = z.union([
  z.array(z.string().min(1)).min(1),
  z
    .string()
    .min(1)
    .transform((raw) =>
      raw
        .split(",")
        .map((world) => world.trim())
        .filter((world) => world.length > 0),
    ),
]);

const ProtectedRegionSchema = z.strictObject({
  name: z.string().min(1),
  box: BoxSchema,
});
const ProtectedRegionListSchema = z.union([
  z.array(ProtectedRegionSchema),
  z
    .string()
    .min(1)
    .transform((raw) => z.array(ProtectedRegionSchema).parse(JSON.parse(raw))),
]);

/**
 * The Zombies settlement arena (TheStorm arena/survival.yml region, x/z
 * bounds) across the full world height: its startup check validates the map,
 * so a stray live edit there breaks the arena.
 */
export const DEFAULT_PROTECTED_REGIONS: readonly ProtectedRegion[] = [
  {
    name: "zombies settlement",
    box: {
      world: "world",
      min: { x: 1710, y: -64, z: 2128 },
      max: { x: 1871, y: 319, z: 2287 },
    },
  },
  {
    name: "Rustworks source site",
    box: {
      world: "world",
      min: { x: 1918, y: -64, z: 2112 },
      max: { x: 2111, y: 319, z: 2311 },
    },
  },
  {
    name: "Settlement arena",
    box: {
      world: "settlement",
      min: { x: -82, y: -64, z: -80 },
      max: { x: 79, y: 319, z: 79 },
    },
  },
  {
    name: "Rustworks arena",
    box: {
      world: "rustworks",
      min: { x: -98, y: -64, z: -100 },
      max: { x: 95, y: 319, z: 99 },
    },
  },
];

/**
 * Daemon settings, layered `env -> ~/.toolkit/config.toml -> default` like the
 * toolkit's own config (the daemon runs from a workstation checkout).
 */
export const MC_DAEMON_CONFIG_DEFINITION = {
  /**
   * kubeconfig context for cluster sandboxes and live tsmc. Explicit so a
   * kubectl `current-context` switch never redirects the harness.
   */
  mcKubeContext: {
    schema: z.string().min(1),
    sources: ["env", "file", "default"],
    default: DEFAULT_KUBE_CONTEXT,
  },
  /**
   * How the harness becomes the scoped mc-harness ServiceAccount:
   * `impersonate` adds `--as` to an operator kubeconfig; `direct` uses
   * `mcKubeConfig`, whose credential already is that ServiceAccount.
   */
  mcKubeIdentity: {
    schema: z.enum(["impersonate", "direct"]),
    sources: ["env", "file", "default"],
    default: "impersonate",
  },
  /** Absolute kubeconfig path for `direct`; unused (and refused) otherwise. */
  mcKubeConfig: {
    schema: z
      .string()
      .refine((value) => path.isAbsolute(value), "must be an absolute path")
      .optional(),
    sources: ["env", "file", "default"],
    default: undefined,
  },
  /** Kill switch for every write to live minecraft-tsmc. */
  mcLiveWrites: {
    schema: BooleanSettingSchema,
    sources: ["env", "file", "default"],
    default: true,
  },
  /** Worlds live block writes may touch. */
  mcLiveWorlds: {
    schema: WorldListSchema,
    sources: ["env", "file", "default"],
    default: [
      "world",
      "frontier",
      "map2",
      "skylands",
      "wilds",
      "peaks",
      "settlement",
      "rustworks",
    ],
  },
  /** Live block writes larger than this are tier 2. */
  mcLiveMaxRegionVolume: {
    schema: z.coerce.number().int().positive(),
    sources: ["env", "file", "default"],
    default: 1_000_000,
  },
  /** Humans this close (blocks) to a live write's box need --allow-players. */
  mcLiveNearPlayerRadius: {
    schema: z.coerce.number().int().min(0),
    sources: ["env", "file", "default"],
    default: 32,
  },
  /**
   * Regions live block writes may not touch without --allow-protected, as a
   * list of `{ name, box: { world, min, max } }` (JSON in the environment).
   */
  mcLiveProtectedRegions: {
    schema: ProtectedRegionListSchema,
    sources: ["env", "file", "default"],
    default: DEFAULT_PROTECTED_REGIONS,
  },
} as const;

export async function loadMcDaemonConfig() {
  return defineConfig({
    definition: MC_DAEMON_CONFIG_DEFINITION,
    sources: {
      env: createEnvSource(Bun.env),
      file: await createFileSource({
        path: path.join(os.homedir(), ".toolkit/config.toml"),
      }),
    },
  });
}

type McDaemonConfig = Awaited<ReturnType<typeof loadMcDaemonConfig>>;

/** The kubeconfig context and, in direct mode, the ServiceAccount's own kubeconfig. */
export async function kubeAccess(
  config: McDaemonConfig,
): Promise<{ context: string; kubeconfig: string | undefined }> {
  const context = await config.value("mcKubeContext");
  const identity = await config.value("mcKubeIdentity");
  const kubeconfig = await config.value("mcKubeConfig");
  if (identity === "direct" && kubeconfig === undefined) {
    throw new Error('mcKubeIdentity = "direct" needs mcKubeConfig');
  }
  if (identity === "impersonate" && kubeconfig !== undefined) {
    throw new Error('mcKubeConfig is only used with mcKubeIdentity = "direct"');
  }
  return { context, kubeconfig };
}

/** The live write guard settings, read per write so config edits apply without a restart. */
export async function liveGuardConfig(
  config: McDaemonConfig,
): Promise<LiveGuardConfig> {
  return {
    writes: await config.value("mcLiveWrites"),
    worlds: await config.value("mcLiveWorlds"),
    maxRegionVolume: await config.value("mcLiveMaxRegionVolume"),
    nearPlayerRadius: await config.value("mcLiveNearPlayerRadius"),
    maxSnapshotVolume: BRIDGE_LIMITS.maxSnapshotVolume,
    protectedRegions: await config.value("mcLiveProtectedRegions"),
  };
}
