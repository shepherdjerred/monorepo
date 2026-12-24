import { randomBytes, randomUUID } from "node:crypto";
import path from "node:path";
import type { TestProject } from "vitest/node";
import { z } from "zod";
import { startFakeBrain, type FakeBrain } from "./harness/fake-brain.ts";
import {
  e2eProfile,
  gameplayFixtures,
  profileResources,
  capacityBootstrapEnvironment,
  type E2eProfile,
} from "./gameplay-fixtures.ts";
import { rwfRecordingSalt } from "./harness/rwf-settings.ts";
import { parseExternalServer } from "#e2e/harness/external/inputs.ts";
import { serverLogs } from "#e2e/harness/external/files.ts";
import { RconClient } from "#e2e/harness/rcon.ts";
import { waitUntil } from "./harness/bot.ts";
import { BOOT_TIMEOUT_MS } from "@shepherdjerred/mc-harness/sandbox/boot.ts";
import { startServer } from "./harness/server.ts";
import type { ServerInfo } from "./harness/paper/server-info.ts";
import {
  configureCapacityFeatures,
  type CapacityFeatureReceipt,
} from "#capacity-features";

declare module "vitest" {
  // Declaration merging with Vitest's ProvidedContext requires an interface.
  export interface ProvidedContext {
    server: ServerInfo;
    brain: { port: number };
    capacityFeatures: CapacityFeatureReceipt | null;
  }
}

const packageRoot = path.resolve(import.meta.dirname, "..", "..");
const stormJar = path.resolve(
  z
    .string()
    .min(1)
    .parse(
      Bun.env["STORM_E2E_PLUGIN_JAR"] ??
        path.join(
          packageRoot,
          "plugin",
          "dist",
          "build",
          "libs",
          "TheStorm.jar",
        ),
    ),
);
const ownedConfigDir = path.join(
  packageRoot,
  "server",
  "owned",
  "plugins",
  "TheStorm",
);

function historicalShopEnvironment(): Record<string, string> {
  const mode = Bun.env["STORM_E2E_HISTORICAL_SHOPS"];
  return mode === undefined ? {} : { STORM_E2E_HISTORICAL_SHOPS: mode };
}

function worldSignProofEnvironment(): Record<string, string> {
  return Bun.env["STORM_E2E_WORLD_SIGNS"] === "1"
    ? { STORM_E2E_WORLD_SIGNS: "1" }
    : {};
}

function historicalTownEnvironment(): Record<string, string> {
  return Bun.env["STORM_E2E_HISTORICAL_TOWNS"] === "1"
    ? { STORM_E2E_HISTORICAL_TOWNS: "1" }
    : {};
}

async function restoreReviewedShops(server: ServerInfo): Promise<void> {
  if (Bun.env["STORM_E2E_HISTORICAL_SHOPS"] === undefined) return;
  await waitUntil(
    "world shop index ready",
    async () => /Indexed \d+ world shops/u.test(await serverLogs(server)),
    30_000,
  );
  const rcon = await RconClient.connect({
    host: server.host,
    port: server.rconPort,
    password: server.rconPassword,
    timeoutMs: 30_000,
  });
  try {
    const reply = await rcon.command("shoprestore apply");
    if (reply.includes("Unknown or incomplete command"))
      throw new Error(`Legacy restoration command was rejected: ${reply}`);
  } finally {
    rcon.close();
  }
  await waitUntil(
    "explicit legacy shop conversion complete",
    async () => {
      const logs = await serverLogs(server);
      if (logs.includes("Legacy shop operation failed"))
        throw new Error(logs.slice(-12_000));
      return logs.includes("Completed reviewed legacy shop conversion");
    },
    180_000,
  );
}

function savedLogPath(full: boolean): string {
  return path.join(
    packageRoot,
    ".cache",
    "e2e",
    ...(full ? ["full"] : []),
    "latest-server.log",
  );
}

const ARENA_FAILURE_MARKERS = [
  "Could not prepare arenas; admission is disabled",
  "The Storm failed to enable",
  "Error occurred while enabling",
] as const;

export async function arenaAdmission(
  server: ServerInfo,
  options?: {
    readLogs?: (server: ServerInfo) => Promise<string>;
    sleep?: (ms: number) => Promise<void>;
    maxAttempts?: number;
  },
): Promise<void> {
  const readLogs = options?.readLogs ?? serverLogs;
  const sleep = options?.sleep ?? Bun.sleep;
  const maxAttempts = options?.maxAttempts ?? 120;
  // An idle runner can report "open" before asynchronous map validation finishes.
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const logs = await readLogs(server);
    if (logs.includes("Prepared arena maps; admission is open")) return;
    const failure = ARENA_FAILURE_MARKERS.find((marker) =>
      logs.includes(marker),
    );
    if (failure !== undefined) {
      throw new Error(
        `Arena startup failed (${failure}):\n${logs.slice(-8000)}`,
      );
    }
    await sleep(500);
  }
  throw new Error("The authored arenas did not open after Paper startup");
}

/** Publish the validated preboot receipt before any Paper process can evaluate its first lobby. */
async function capacityFeatureSetup(
  project: TestProject,
  profile: E2eProfile,
  brain: FakeBrain,
) {
  try {
    const features = await configureCapacityFeatures(profile, brain.port);
    if (features !== null)
      await Bun.write(
        path.join(
          packageRoot,
          ".cache/e2e/capacity",
          `feature-bootstrap-${randomUUID()}.json`,
        ),
        JSON.stringify(features, null, 2) + "\n",
      );
    project.provide("capacityFeatures", features);
  } catch (error) {
    await brain.stop();
    throw error;
  }
}

export default async function setup(project: TestProject) {
  const profile = e2eProfile();
  const bootstrap = capacityBootstrapEnvironment(profile);
  // The load profile is full plus the load-test switch and production limits.
  const full = profile !== "e2e";
  // The agent refuses to start without its token, so both local and external
  // runs use the same strict fake brain contract.
  const external = Bun.env["STORM_E2E_HOST"] !== undefined;
  if (external) {
    const { server, brain } = parseExternalServer(Bun.env, profile);
    if (full) await arenaAdmission(server);
    project.provide("server", server);
    project.provide("brain", { port: brain.port });
    project.provide("capacityFeatures", null);
    return;
  }
  const brainToken = randomBytes(24).toString("hex");
  const brain = startFakeBrain(brainToken);
  await capacityFeatureSetup(project, profile, brain);
  const brainBaseUrl = `http://host.docker.internal:${brain.port.toString()}`;
  if (!(await Bun.file(stormJar).exists())) {
    await brain.stop();
    throw new Error(
      `${stormJar} is missing; build it first with: bunx turbo run build --filter=@shepherdjerred/the-storm`,
    );
  }

  const resources = profileResources(profile);
  const server = await startServer({
    cacheDir: path.join(
      packageRoot,
      ".cache",
      "e2e",
      ...(profile === "e2e" ? [] : [profile]),
    ),
    bootTimeoutMs: BOOT_TIMEOUT_MS,
    warmCache: Bun.env["STORM_E2E_COLD"] !== "1",
    stormJar,
    ...(await gameplayFixtures(packageRoot, profile)),
    ...(Bun.env["STORM_E2E_SEASONAL_CONFIG"] === undefined
      ? {}
      : {
          seasonalConfig: await Bun.file(
            Bun.env["STORM_E2E_SEASONAL_CONFIG"],
          ).text(),
        }),
    ...(resources === undefined ? {} : { resources }),
    ownedConfigDir,
    env: {
      ...worldSignProofEnvironment(),
      ...bootstrap,
      ...historicalShopEnvironment(),
      ...historicalTownEnvironment(),
      // The managed-flag gates (rwf join here; the merchant in the full suite)
      // evaluate against the fake brain's Flags double.
      FLAGS_URL: brainBaseUrl,
      FLAGS_DEPLOYMENT: "minecraft/tsmc",
      ANALYTICS_INGEST_URL: brainBaseUrl,
      ANALYTICS_WRITE_TOKEN: "sjw_test",
      RWF_RECORDING_SALT: rwfRecordingSalt,
      // The load test reads spark's tick percentiles and the long bot
      // overview from the console, which RCON cannot return.
      ...(profile === "load" || profile === "capacity"
        ? { CREATE_CONSOLE_IN_PIPE: "true" }
        : {}),
      // Deliberately malformed test token: JDA rejects it locally, without
      // authenticating to or posting in a real Discord server.
      ...(full
        ? {
            DISCORD_BOT_TOKEN: "invalid-storm-fixture-token",
            DISCORD_CHANNEL_ID: "1",
          }
        : {}),
    },
    brain: { baseUrl: brainBaseUrl, token: brainToken },
    sweep: {
      intervalMinutes: 1,
      redriveAfterMinutes: 0,
      redriveBackoffMinutes: 0,
      slaAfterMinutes: 10_080,
    },
    agent: { mode: full ? "active" : "shadow", reviewSamplePercent: 100 },
    ...(Bun.env["STORM_E2E_WORLD_DIR"] === undefined
      ? {}
      : {
          worldDir: z.string().min(1).parse(Bun.env["STORM_E2E_WORLD_DIR"]),
        }),
    ...(Bun.env["STORM_E2E_EXPORT_WORLD_DIR"] === undefined
      ? {}
      : {
          exportWorldDir: z
            .string()
            .min(1)
            .parse(Bun.env["STORM_E2E_EXPORT_WORLD_DIR"]),
        }),
  });
  if (server.info.kind === "container") {
    console.warn(
      `[e2e] Paper ${server.info.containerId.slice(0, 12)} ready in ${server.info.bootMs.toString()}ms`,
    );
  }
  try {
    if (full) await arenaAdmission(server.info);
    await restoreReviewedShops(server.info);
  } catch (error) {
    await Bun.write(savedLogPath(full), await serverLogs(server.info));
    await server.stop();
    await brain.stop();
    throw error;
  }
  project.provide("server", server.info);
  project.provide("brain", { port: brain.port });
  return async () => {
    try {
      // Preserve the complete server output before removing the disposable
      // container. This is the only useful evidence for boot and disconnect
      // failures in local E2E runs.
      await Bun.write(savedLogPath(full), await serverLogs(server.info));
    } finally {
      await server.stop();
      await brain.stop();
    }
  };
}
