import path from "node:path";
import {
  captureModules,
  importedNormalWorlds,
} from "#sandbox/capture-features.ts";
import {
  citizens,
  coreProtect,
  luckPerms,
  multiverseCore,
  serverImage,
  worldEdit,
  type PluginPin,
} from "#src/pins.ts";
import type {
  ProviderKind,
  SandboxCreateRequest,
  SandboxSummary,
} from "#protocol/ipc.ts";
import { BRIDGE_BUILD_COMMAND, BRIDGE_JAR } from "#protocol/paths.ts";
import { basePaperEnv } from "#sandbox/paper-env.ts";
import {
  STORM_BUILD_COMMAND,
  STORM_DEV_WITH_CREATIVE,
  STORM_NAV_ASSETS,
  STORM_PATHS,
  stormImageConfig,
} from "#sandbox/storm.ts";

export const GAME_PORT = 25_565;
export const RCON_PORT = 25_575;
export const BRIDGE_PORT = 25_580;

/** Flat world whose only layer is air: a blank canvas for building. */
const VOID_GENERATOR = JSON.stringify({
  layers: [{ block: "minecraft:air", height: 1 }],
  biome: "minecraft:the_void",
});

/**
 * One thing copied into the sandbox's /plugins mount from this repository.
 * `target` is relative to /plugins. Missing build outputs fail with `build`.
 */
export type StagedEntry =
  | {
      kind: "capture-content";
      source: string;
      target: string;
      content:
        | "towns"
        | "parcels"
        | "heritage"
        | "essentials"
        | "world"
        | "travel"
        | "stargates"
        | "multiverse"
        | "arena-survival"
        | "shards"
        | "seasonal";
      spawn: [number, number, number];
      sha256: string;
      additionalWorlds?: readonly string[];
      publicHub?: boolean;
    }
  | { kind: "repo-file"; source: string; target: string; build?: string }
  | {
      kind: "repo-dir";
      source: string;
      target: string;
      /**
       * Files of the directory that Git does not hold. When the source tree
       * carries `manifest`, they are made present and exact before the copy,
       * by running `fetch` from the repository root if any is not.
       */
      assets?: { manifest: string; fetch: readonly string[] };
    }
  | {
      kind: "storm-config";
      /** The repository-owned config.yml whose module keys are kept. */
      source: string;
      target: string;
      modules: readonly string[];
      /** Module keys baked into the exact selected image digest. */
      moduleKeys?: readonly string[];
    };

export type ResolvedProfile = {
  image: string;
  /** Repository-owned icon seeded into /data before Paper starts. */
  serverIcon?: string;
  env: Record<string, string>;
  /** Pinned third-party jars staged into /plugins. */
  plugins: readonly PluginPin[];
  /** Repository outputs and config staged into /plugins, in order. */
  staged: readonly StagedEntry[];
  /** Baked images retain their /plugins tree and mount only added fixture files. */
  pluginMount: "directory" | "files";
  /**
   * Seed /data with the pinned Paper jar and a throttle-free bukkit.yml. Off
   * for the published storm image: it bakes its own Paper and config, and its
   * entrypoint refuses a non-empty /data that lacks its progression marker.
   */
  seedData: boolean;
  ports: readonly number[];
  /** Where the profile runs when the request names no provider. */
  defaultProvider: ProviderKind;
  /** Container memory for cluster sandboxes; the JVM heap is env MEMORY. */
  memory: { request: string; limit: string };
};

/** Whether a profile stages anything into /plugins (else the image's own plugins stand). */
export function stagesPlugins(profile: ResolvedProfile): boolean {
  return profile.plugins.length > 0 || profile.staged.length > 0;
}

/** Relative paths mounted from staging; the empty path mounts the complete plugin directory. */
export function pluginMountTargets(profile: ResolvedProfile): string[] {
  if (!stagesPlugins(profile)) return [];
  if (profile.pluginMount === "directory") return [""];
  if (
    profile.plugins.length > 0 ||
    profile.staged.some((entry) => entry.kind === "repo-dir")
  ) {
    throw new Error("File plugin mounts require individually staged files");
  }
  return profile.staged.map((entry) => entry.target);
}

type Secrets = { bridgeToken: string; rconPassword: string };

const bridgeJar: StagedEntry = {
  kind: "repo-file",
  source: BRIDGE_JAR,
  target: "MCBridge.jar",
  build: BRIDGE_BUILD_COMMAND,
};

function bridgeAndRconEnv(secrets: Secrets): Record<string, string> {
  return {
    ENABLE_RCON: "true",
    RCON_PASSWORD: secrets.rconPassword,
    MC_BRIDGE_TOKEN: secrets.bridgeToken,
    MC_BRIDGE_PORT: BRIDGE_PORT.toString(),
    MC_BRIDGE_BIND: "0.0.0.0",
  };
}

function serverEnv(
  world: SandboxCreateRequest["world"],
  secrets: Secrets,
): Record<string, string> {
  const env: Record<string, string> = {
    ...basePaperEnv("seeded"),
    ...(world === "real-map"
      ? { LEVEL_TYPE: "minecraft:normal", VIEW_DISTANCE: "12", MEMORY: "3G" }
      : {}),
    ...(world === "void" ? { GENERATOR_SETTINGS: VOID_GENERATOR } : {}),
    ...bridgeAndRconEnv(secrets),
  };
  if (world === "real-map") {
    delete env["GENERATOR_SETTINGS"];
  }
  return env;
}

const PAPER_MEMORY = { request: "1536Mi", limit: "2Gi" } as const;

/**
 * The `paper` profile: pinned Paper 26.3 with WorldEdit, Citizens (test
 * actors) and MCBridge, offline mode, peaceful, no spawn protection, RCON on.
 * The bridge listens on all interfaces inside the container; Docker publishes
 * it to host loopback only and the cluster reaches it by port-forward.
 */
function paperProfile(
  world: SandboxCreateRequest["world"],
  secrets: Secrets,
): ResolvedProfile {
  return {
    image: serverImage,
    env: serverEnv(world, secrets),
    plugins: [worldEdit, citizens],
    staged: [bridgeJar],
    pluginMount: "directory",
    seedData: true,
    ports: [GAME_PORT, RCON_PORT, BRIDGE_PORT],
    defaultProvider: "docker",
    memory: PAPER_MEMORY,
  };
}

/**
 * The `storm-dev` profile: the `paper` profile plus the locally built
 * TheStorm.jar with its required plugins and repository-owned config, the
 * fixtures that prepare the protected arena worlds, modules in STORM_DEV_MODULES,
 * and the mechanics E2E plugin (the production
 * mechanics module plus its bridge and super-push fixtures at x 400-415).
 * Mirrors the-storm's six-module E2E suite without the storm-brain agent.
 */
function stormDevProfile(
  world: SandboxCreateRequest["world"],
  secrets: Secrets,
): ResolvedProfile {
  return {
    image: serverImage,
    serverIcon: STORM_PATHS.serverIcon,
    env: {
      ...serverEnv(world, secrets),
      // TheStorm requires bootstrap Flags settings even when rollout checks
      // are intentionally inert in a disposable local sandbox.
      FLAGS_URL: "http://127.0.0.1:9",
      FLAGS_DEPLOYMENT: "minecraft/tsmc",
      FLAGS_TRANSPORT: "trpc",
      // Loads an empty creative plot world before the module enables. Production
      // does not set this, so a missing restored world still refuses to start.
      THESTORM_CREATIVE_BOOTSTRAP: "true",
    },
    plugins: [worldEdit, citizens, coreProtect, luckPerms, multiverseCore],
    staged: [
      bridgeJar,
      {
        kind: "repo-file",
        source: STORM_PATHS.jar,
        target: "TheStorm.jar",
        build: STORM_BUILD_COMMAND,
      },
      {
        kind: "repo-file",
        source: STORM_PATHS.fixturesJar,
        target: "TheStormFixtures.jar",
        build: STORM_BUILD_COMMAND,
      },
      {
        kind: "repo-dir",
        source: STORM_PATHS.ownedConfigDir,
        target: "TheStorm",
        assets: STORM_NAV_ASSETS,
      },
      {
        kind: "repo-dir",
        source: STORM_PATHS.ownedCitizensDir,
        target: "Citizens",
      },
      {
        kind: "storm-config",
        source: path.join(STORM_PATHS.ownedConfigDir, "config.yml"),
        target: path.posix.join("TheStorm", "config.yml"),
        modules: STORM_DEV_WITH_CREATIVE,
      },
      {
        kind: "repo-file",
        source: STORM_PATHS.mechanicsE2eJar,
        target: "TheStormMechanicsE2E.jar",
        build: STORM_BUILD_COMMAND,
      },
      {
        kind: "repo-file",
        source: path.join(STORM_PATHS.ownedConfigDir, "mechanics.yml"),
        target: path.posix.join("TheStormMechanicsE2E", "mechanics.yml"),
      },
    ],
    pluginMount: "directory",
    seedData: true,
    ports: [GAME_PORT, RCON_PORT, BRIDGE_PORT],
    defaultProvider: "docker",
    memory: { request: "2Gi", limit: "3Gi" },
  };
}

/**
 * The published minecraft-tsmc image booted against a disposable fresh world.
 * The image bakes Paper, every plugin and owned config. Stage a module overlay
 * so local gameplay modules start while RWF stays off because its production
 * world and recording salt do not exist in this fresh sandbox.
 * MCBridge must be baked into the image (the-storm server Dockerfile); an
 * image without it never answers the bridge health check. Amd64-only, so it
 * defaults to the cluster.
 */
function stormImageProfile(
  image: string,
  config: NonNullable<SandboxCreateRequest["publishedConfig"]>,
) {
  const imageConfig = stormImageConfig(image, config);
  return (
    _world: SandboxCreateRequest["world"],
    secrets: Secrets,
  ): ResolvedProfile => ({
    image,
    env: {
      EULA: "TRUE",
      ONLINE_MODE: "FALSE",
      MEMORY: "3G",
      SPAWN_PROTECTION: "0",
      CFG_PROXY_PROTOCOL: "false",
      STORM_BRAIN_BEARER_TOKEN: "storm-sandbox-brain-token",
      DISCORD_BOT_TOKEN: "invalid-storm-fixture-token",
      DISCORD_CHANNEL_ID: "1",
      // Pseudonymization only in disposable sandboxes; never used in production.
      RWF_RECORDING_SALT: "mc-harness-storm-fixture-recording-salt",
      // Keep flag-gated rollouts suspended while the disposable server boots;
      // the unreachable Flags endpoint makes rollout evaluation fail closed.
      FLAGS_URL: "http://127.0.0.1:9",
      FLAGS_DEPLOYMENT: "minecraft/tsmc",
      FLAGS_TRANSPORT: "trpc",
      ...bridgeAndRconEnv(secrets),
    },
    plugins: [],
    pluginMount: "files",
    staged: [
      {
        kind: "storm-config",
        source: path.join(STORM_PATHS.ownedConfigDir, "config.yml"),
        target: path.posix.join("TheStorm", "config.yml"),
        modules: imageConfig.enabledModules,
        moduleKeys: imageConfig.moduleKeys,
      },
      {
        kind: "repo-file",
        source: STORM_PATHS.fixturesJar,
        target: "TheStormFixtures.jar",
        build: STORM_BUILD_COMMAND,
      },
    ],
    seedData: false,
    ports: [GAME_PORT, RCON_PORT, BRIDGE_PORT],
    defaultProvider: "kubernetes",
    memory: { request: "3584Mi", limit: "4608Mi" },
  });
}

const PROFILES: Record<
  "paper" | "storm-dev",
  (world: SandboxCreateRequest["world"], secrets: Secrets) => ResolvedProfile
> = {
  paper: paperProfile,
  "storm-dev": stormDevProfile,
};

export function resolveProfile(
  request: Pick<
    SandboxCreateRequest,
    | "profile"
    | "world"
    | "publishedArtifact"
    | "publishedConfig"
    | "mapSpawn"
    | "rollout"
    | "captureFeatures"
  >,
  secrets: Secrets,
  mapSource?: SandboxSummary["mapSource"],
): ResolvedProfile {
  if (
    request.profile === "storm-prod" ||
    request.profile === "storm-candidate"
  ) {
    if (
      request.publishedArtifact === undefined ||
      request.publishedConfig === undefined
    )
      throw new Error(
        "Published Storm profile requires an explicit frozen artifact and source configuration",
      );
    const artifact = request.publishedArtifact;
    return stormImageProfile(
      `${artifact.uri}@${artifact.digest}`,
      request.publishedConfig,
    )(request.world, secrets);
  }
  const profile = PROFILES[request.profile](request.world, secrets);
  if (request.world !== "real-map") return profile;
  if (mapSource === undefined || request.mapSpawn === undefined)
    throw new Error(
      "Real-map profile requires the imported map fingerprint and safe spawn",
    );
  const spawn = request.mapSpawn;
  const additional = captureModules(request.captureFeatures, mapSource);
  const additionalWorlds = importedNormalWorlds(mapSource);
  return {
    ...profile,
    env: {
      ...profile.env,
      THESTORM_CREATIVE_BOOTSTRAP: "false",
      ...(additional.includes("snd")
        ? { RWF_RECORDING_SALT: "mc-harness-local-capture-pseudonym-salt" }
        : {}),
      ...(request.rollout === undefined
        ? {}
        : {
            FLAGS_URL: request.rollout.url,
            FLAGS_DEPLOYMENT: request.rollout.deployment,
            FLAGS_TRANSPORT: "trpc",
          }),
    },
    staged: [
      ...profile.staged
        .filter(
          (entry) =>
            !(
              entry.kind === "repo-file" &&
              [
                "TheStormFixtures.jar",
                "TheStormMechanicsE2E.jar",
                "TheStormMechanicsE2E/mechanics.yml",
              ].includes(entry.target)
            ),
        )
        .map((entry) =>
          entry.kind === "storm-config"
            ? {
                ...entry,
                modules: [
                  "economy",
                  "mail",
                  "chat",
                  "tracks",
                  "skylands",
                  "towns",
                  "tickets",
                  "essentials",
                  "world",
                  "qol",
                  "shops",
                  "mechanics",
                  "skills",
                  "spells",
                  // Seasonal content pays Storm Shards and grants titles.
                  "shards",
                  "titles",
                  "seasonal",
                  ...additional,
                  ...(mapSource.dimensions?.includes("minecraft:creative") ===
                  true
                    ? ["creative"]
                    : []),
                ],
              }
            : entry,
        ),
      {
        kind: "capture-content",
        source: path.join(STORM_PATHS.ownedConfigDir, "world.yml"),
        target: "Multiverse-Core/worlds.yml",
        content: "multiverse",
        spawn,
        sha256: mapSource.sha256,
        additionalWorlds,
      },
      {
        kind: "capture-content",
        source: path.join(STORM_PATHS.ownedConfigDir, "towns.yml"),
        target: "TheStorm/towns.yml",
        content: "towns",
        spawn,
        sha256: mapSource.sha256,
      },
      {
        kind: "capture-content",
        source: path.join(STORM_PATHS.ownedConfigDir, "parcels.yml"),
        target: "TheStorm/parcels.yml",
        content: "parcels",
        spawn,
        sha256: mapSource.sha256,
      },
      {
        kind: "capture-content",
        source: path.join(STORM_PATHS.ownedConfigDir, "heritage.yml"),
        target: "TheStorm/heritage.yml",
        content: "heritage",
        spawn,
        sha256: mapSource.sha256,
      },
      {
        kind: "capture-content",
        source: path.join(STORM_PATHS.ownedConfigDir, "essentials.yml"),
        target: "TheStorm/essentials.yml",
        content: "essentials",
        spawn,
        sha256: mapSource.sha256,
      },
      ...(["world", "travel", "stargates", "shards"] as const).map(
        (content) => ({
          kind: "capture-content" as const,
          source: path.join(STORM_PATHS.ownedConfigDir, `${content}.yml`),
          target: `TheStorm/${content}.yml`,
          content,
          publicHub: request.captureFeatures?.includes("public-hub") === true,
          spawn,
          sha256: mapSource.sha256,
          additionalWorlds,
        }),
      ),
      ...(request.captureFeatures?.includes("stormnight") === true
        ? [
            {
              kind: "capture-content" as const,
              source: path.join(STORM_PATHS.ownedConfigDir, "seasonal.yml"),
              target: "TheStorm/seasonal.yml",
              content: "seasonal" as const,
              spawn,
              sha256: mapSource.sha256,
            },
          ]
        : []),
      ...["survival", "rustworks"].map((arena) => ({
        kind: "capture-content" as const,
        source: path.join(STORM_PATHS.ownedConfigDir, "arena", `${arena}.yml`),
        target: `TheStorm/arena/${arena}.yml`,
        content: "arena-survival" as const,
        spawn,
        sha256: mapSource.sha256,
        additionalWorlds,
      })),
    ],
  };
}

/** The provider a request runs on: its own choice, else the profile's default. */
export function providerFor(
  request: Pick<
    SandboxCreateRequest,
    "profile" | "world" | "provider" | "publishedArtifact" | "publishedConfig"
  >,
): ProviderKind {
  return (
    request.provider ??
    (request.profile === "storm-prod" || request.profile === "storm-candidate"
      ? "kubernetes"
      : PROFILES[request.profile](request.world, {
          bridgeToken: "0".repeat(48),
          rconPassword: "0".repeat(48),
        }).defaultProvider)
  );
}
