import { createHash } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { stormModuleConfig } from "@shepherdjerred/mc-harness/sandbox/storm.ts";
import type { ServerResources, StartServerOptions } from "./harness/server.ts";
import { CapacityBootstrapSchema } from "#capacity-runtime";
import {
  fullRwfTestSettings,
  rwfTestSettings,
  suiteMaps,
} from "./harness/rwf-settings.ts";

/**
 * Which server a run boots. `e2e` is the focused suite with rwf played by
 * humans only; `full` enables every shipped module plus rwf and its bots.
 * `load` retains the historical four-CPU test shape; `capacity` uses a
 * measured CPU cap and imported maps to judge the requested higher match limits.
 */
export type E2eProfile = "e2e" | "full" | "load" | "capacity";

const ProfileSchema = z.enum(["e2e", "full", "load", "capacity"]);

/** JVM bootstrap candidate only; the default remains the existing8G floor until qualified. */
export function capacityBootstrap() {
  const raw = Bun.env["STORM_CAPACITY_INITIAL_HEAP"];
  const absent = raw === undefined || raw === "";
  return CapacityBootstrapSchema.parse({
    initialHeap: absent ? "8G" : raw,
    source: absent ? "default" : "environment",
  });
}

export function capacityBootstrapEnvironment(
  profile: E2eProfile,
): Partial<Record<"INIT_MEMORY", "1G" | "8G">> {
  return profile === "capacity"
    ? { INIT_MEMORY: capacityBootstrap().initialHeap }
    : {};
}

export function capacityMap(): string {
  return z
    .enum(["apex-expanse", "warlords-castles"])
    .parse(Bun.env["STORM_CAPACITY_MAP"]);
}

export function capacityResources(): ServerResources & { cpus: number } {
  return {
    cpus: z.coerce
      .number()
      .pipe(
        z.union([
          z.literal(3),
          z.literal(4),
          z.literal(6),
          z.literal(8),
          z.literal(12),
        ]),
      )
      .parse(Bun.env["STORM_CAPACITY_CPUS"] ?? 3),
    heap: "8G",
    memoryLimit: "10g",
  };
}

/** Native gameplay acceptance for a specific tier; the original 256-player run stays the default. */
export function capacityNativeTotal(): number {
  return z
    .enum(["64", "100", "128", "192", "256"])
    .transform(Number)
    .parse(Bun.env["STORM_CAPACITY_NATIVE_TOTAL"] ?? "256");
}

/** Explicit workers for CPU calibration; default behavior retains the shipped four-worker ceiling. */
export function capacityWorkers(): number {
  const cpus = capacityResources().cpus;
  const workers = z.coerce
    .number()
    .int()
    .min(1)
    .max(10)
    .parse(Bun.env["STORM_CAPACITY_WORKERS"] ?? Math.min(4, cpus - 1));
  if (workers >= cpus)
    throw new Error("Capacity workers must leave at least one CPU for Paper");
  return workers;
}

/** The profile from STORM_E2E_PROFILE, or STORM_E2E_FULL=1 as the CI lanes set it. */
export function e2eProfile(): E2eProfile {
  const named = Bun.env["STORM_E2E_PROFILE"];
  if (named !== undefined) {
    return ProfileSchema.parse(named);
  }
  return Bun.env["STORM_E2E_FULL"] === "1" ? "full" : "e2e";
}

/**
 * Full-profile worlds build both SettlementBlueprint and rustworks across six
 * dimensions during arena preparation, exceeding the 1G default heap without
 * needing a benchmark CPU cap on local workstations.
 */
export function fullResources(): ServerResources {
  return {
    heap: "8G",
    memoryLimit: "10g",
  };
}

/**
 * The load profile retains its historical 4-CPU cap, 8G heap and 10Gi memory
 * limit. The CPU is capped so numbers do not depend on the workstation's spare cores;
 * `STORM_E2E_LOAD_CPUS` measures another cap (6 to size the pod).
 */
export function loadResources(): ServerResources & { cpus: number } {
  const cpus = Bun.env["STORM_E2E_LOAD_CPUS"];
  return {
    cpus:
      cpus === undefined
        ? 4
        : z.coerce.number().int().min(1).max(16).parse(cpus),
    heap: "8G",
    memoryLimit: "10g",
  };
}

export function profileResources(
  profile: E2eProfile,
): ServerResources | undefined {
  switch (profile) {
    case "e2e":
      return undefined;
    case "full":
      return fullResources();
    case "load":
      return loadResources();
    case "capacity":
      return capacityResources();
  }
}

const OwnedModulesSchema = z
  .object({ modules: z.record(z.string(), z.boolean()) })
  .strict();

/** The shipped config with rwf and rwfbots switched on as well. */
function withBots(owned: string): string {
  const enabled = Object.entries(
    OwnedModulesSchema.parse(Bun.YAML.parse(owned)).modules,
  )
    .filter(([, on]) => on)
    .map(([module]) => module);
  return stormModuleConfig(owned, [...enabled, "snd", "sndbots"]);
}

/** Local Docker and CI sidecars use the same module and fixture contract per profile. */
export async function gameplayFixtures(
  packageRoot: string,
  profile: E2eProfile,
): Promise<
  Pick<
    StartServerOptions,
    | "stormConfig"
    | "fixturesJar"
    | "mechanicsE2eJar"
    | "mechanicsConfig"
    | "stargatesConfig"
    | "townsConfig"
    | "resetConfig"
    | "rwf"
    | "rwfMap"
    | "rwfbotsConfig"
    | "survivalConfig"
    | "computeConfig"
  >
> {
  return {
    ...(await profileFixtures(packageRoot, profile)),
    // These suites assert authored Training Yard coordinates, bombs and spawn capacity.
    rwfMap: profile === "capacity" ? capacityMap() : "training-yard",
    ...(profile === "capacity"
      ? { rwfbotsConfig: await capacityBotsConfig(packageRoot) }
      : {}),
  };
}

async function profileFixtures(
  packageRoot: string,
  profile: E2eProfile,
): Promise<
  Pick<
    StartServerOptions,
    | "stormConfig"
    | "fixturesJar"
    | "mechanicsE2eJar"
    | "mechanicsConfig"
    | "stargatesConfig"
    | "townsConfig"
    | "resetConfig"
    | "rwf"
    | "survivalConfig"
    | "computeConfig"
  >
> {
  const content = path.join(packageRoot, "server/owned/plugins/TheStorm");
  const owned = await Bun.file(path.join(content, "config.yml")).text();
  const survival = await Bun.file(
    path.join(content, "arena/survival.yml"),
  ).text();
  // The fixtures plugin builds synthetic worlds and stands for whichever
  // modules the staged config switches on (every one in the full suite; the
  // rwf world alone here) before TheStorm enables.
  const fixturesJar = path.join(
    packageRoot,
    "plugin/dist/build/libs/TheStormFixtures.jar",
  );
  switch (profile) {
    case "capacity": {
      return {
        computeConfig: `maxThreads: ${capacityWorkers().toString()}\n`,
        stormConfig: withBots(owned),
        survivalConfig: survival.replace(/^enabled: false$/mu, "enabled: true"),
        fixturesJar,
        rwf: {
          kits: [],
          ...fullRwfTestSettings,
          countdown: "PT60S",
          maxCombatants: 256,
        },
      };
    }
    case "full": {
      // Every shipped module plus Search and Destroy with its bots, which
      // fill each countdown to the owned targetCombatants (8). The countdown
      // is long enough for the bots to walk in, wander and try kits in the
      // lobby before the match.
      return {
        stormConfig: withBots(owned),
        stargatesConfig: await Bun.file(
          path.join(packageRoot, "tests/e2e/fixture-stargates.yml"),
        ).text(),
        // A lock limit below the 70 imported historical locks, so the
        // historical-locks case proves imports do not spend the quota.
        townsConfig: withLockLimit(
          await Bun.file(path.join(content, "towns.yml")).text(),
          64,
        ),
        survivalConfig: survival.replace(/^enabled: false$/mu, "enabled: true"),
        fixturesJar,
        rwf: { kits: [], ...fullRwfTestSettings, maps: suiteMaps },
      };
    }
    case "load": {
      // One human plus up to 100 load-test bots.
      return {
        stormConfig: withBots(owned),
        survivalConfig: survival.replace(/^enabled: false$/mu, "enabled: true"),
        fixturesJar,
        rwf: {
          kits: [],
          ...rwfTestSettings,
          maxCombatants: 101,
          loadtest: true,
          maps: suiteMaps,
        },
      };
    }
    case "e2e": {
      // The focused suite's mechanics plugin owns its listener and
      // geometry; the full suite instead runs the production module with
      // disposable worlds. World, QoL, and mobs stay on so first join has
      // the biome dialog, compass, and beginner protection.
      return {
        stormConfig: stormModuleConfig(owned, [
          "messages",
          "friends",
          "economy",
          "mail",
          "chat",
          "safety",
          "tracks",
          "towns",
          "world",
          "essentials",
          "qol",
          "mobs",
          "tickets",
          "agent",
          "snd",
          "reset",
          "settings",
          ...(Bun.env["STORM_E2E_HISTORICAL_SHOPS"] === undefined
            ? []
            : ["shops"]),
          ...(Bun.env["STORM_E2E_HISTORICAL_MECHANICS"] === "1"
            ? ["mechanics"]
            : []),
        ]),
        fixturesJar,
        resetConfig: withAlwaysAllowed(
          await Bun.file(path.join(content, "reset.yml")).text(),
          offlineUuid(resetOwner),
        ),
        rwf: { kits: [], ...rwfTestSettings, maps: suiteMaps },
        ...(Bun.env["STORM_E2E_HISTORICAL_MECHANICS"] === "1"
          ? {}
          : {
              mechanicsE2eJar: path.join(
                packageRoot,
                "plugin/modules/mechanics/build/libs/TheStormMechanicsE2E.jar",
              ),
              mechanicsConfig: await Bun.file(
                path.join(content, "mechanics.yml"),
              ).text(),
            }),
      };
    }
  }
}

/** The focused suite's bot that reset.yml always allows, with no permission grant. */
export const resetOwner = "ResetOwner";

/** The UUID an offline-mode server gives {@code name}, as Java's nameUUIDFromBytes derives it. */
export function offlineUuid(name: string): string {
  const hash = createHash("md5").update(`OfflinePlayer:${name}`).digest();
  hash[6] = ((hash[6] ?? 0) & 0x0f) | 0x30;
  hash[8] = ((hash[8] ?? 0) & 0x3f) | 0x80;
  const hex = hash.toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

function withAlwaysAllowed(owned: string, uuid: string): string {
  const overlaid = owned.replace(
    /^alwaysAllowed: \[(.+)\]$/mu,
    (_line, ids: string) => `alwaysAllowed: [${ids}, ${uuid}]`,
  );
  if (overlaid === owned)
    throw new Error("The reset fixture could not find alwaysAllowed");
  return overlaid;
}

async function capacityBotsConfig(packageRoot: string): Promise<string> {
  const owned = await Bun.file(
    path.join(packageRoot, "server/owned/plugins/TheStorm/sndbots.yml"),
  ).text();
  const raw = Bun.env["STORM_CAPACITY_RAY_BUDGET"];
  if (raw === undefined) return owned;
  const budget = z.coerce.number().int().positive().parse(raw);
  const overlaid = owned.replace(
    /^ {2}losRayBudgetPerThink: \d+$/mu,
    `  losRayBudgetPerThink: ${budget.toString()}`,
  );
  if (
    overlaid === owned &&
    !owned.includes(`  losRayBudgetPerThink: ${budget.toString()}`)
  ) {
    throw new Error("The capacity fixture could not find the LOS budget");
  }
  return overlaid;
}

/** The owned towns.yml with a different locks.maxPerPlayer. */
function withLockLimit(towns: string, limit: number): string {
  const limited = towns.replace(
    /^ {2}maxPerPlayer: \d+$/mu,
    `  maxPerPlayer: ${limit.toString()}`,
  );
  if (limited === towns)
    throw new Error("towns.yml has no locks.maxPerPlayer to override");
  return limited;
}
