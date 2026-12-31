import { seedDemoData } from "@shepherdjerred/storm-stats/seed-demo.ts";
import { createDemoSkinTexturePort } from "./demo/skins.ts";
import { Hono } from "hono";
import { registerOwnerReads } from "./read/player-history.ts";
import { DEMO_PLAYERS } from "./demo/profiles.ts";
import { createIngestApp, createPublicApp, createStaffApp } from "./app.ts";
import {
  createStormStatsBehaviorResolver,
  loadStormStatsBootstrap,
  readStaffRetentionMode,
  type EnvMap,
} from "./config.ts";
import { initStormStatsFlags, shutdownStormStatsFlags } from "./flags.ts";
import { LiveMapPresenceCache } from "./livemap-presence.ts";
import { createStormStatsMetrics, type StormStatsMetrics } from "./metrics.ts";
import {
  SkinTextureService,
  createMojangSkinTexturePort,
} from "./skin-textures.ts";
import { StormStatsStore } from "./store.ts";
import { captureStormStatsError } from "./error-reporting.ts";

export type StormStatsRunningServer = {
  readonly port: number;
  readonly hostname: string | undefined;
  readonly adminPort: number | undefined;
  readonly ownerPort: number | undefined;
  readonly ingestPort: number | undefined;
  readonly store: StormStatsStore;
  readonly metrics: StormStatsMetrics;
  readonly stop: (closeActiveConnections?: boolean) => Promise<void>;
};

export type StartStormStatsOptions = {
  readonly port?: number;
  readonly hostname?: string;
  readonly env?: EnvMap;
  readonly clientRoot?: string;
};

function startOwnerListener(
  port: number | undefined,
  hostname: string,
  store: StormStatsStore,
  servers: ReturnType<typeof Bun.serve>[],
): number | undefined {
  if (port === undefined) return undefined;
  // XenForo supplies the verified UUID. Only its web pod has network access.
  const app = new Hono();
  registerOwnerReads(app, store, () => new Date());
  const server = Bun.serve({ hostname, port, fetch: app.fetch });
  servers.push(server);
  if (server.port === undefined)
    throw new Error("storm-stats owner listener did not bind a TCP port");
  return server.port;
}

export async function startStormStatsServer(
  options: StartStormStatsOptions = {},
): Promise<StormStatsRunningServer> {
  const env = options.env ?? Bun.env;
  const bootstrap = loadStormStatsBootstrap(env);
  const port = options.port ?? bootstrap.port;
  const hostname = options.hostname ?? bootstrap.host;
  const clientRoot = options.clientRoot ?? bootstrap.clientRoot;

  const metrics = createStormStatsMetrics();
  const flagsInitialized = await initStormStatsFlags({
    env,
    mode: bootstrap.featureFlagsMode,
    metrics: metrics.featureFlags,
  });

  const behavior = createStormStatsBehaviorResolver({
    env,
    environmentStage: bootstrap.environment,
    flagsDisabled: !flagsInitialized,
  });

  const store = StormStatsStore.open(bootstrap.databasePath);
  const liveMapPresence = new LiveMapPresenceCache();
  // Demo mode serves generated skins; otherwise heads come from Mojang.
  const skinTextures = new SkinTextureService({
    storage: store,
    port: bootstrap.seedDemo
      ? createDemoSkinTexturePort(DEMO_PLAYERS.map((p) => p.index))
      : createMojangSkinTexturePort(),
  });
  const startedServers: ReturnType<typeof Bun.serve>[] = [];

  try {
    if (bootstrap.seedDemo && store.playerCount() === 0) {
      const seeded = seedDemoData(store);
      console.warn(
        JSON.stringify({
          message: "storm_stats_demo_seeded",
          service: "storm-stats",
          playersSeeded: seeded.playersSeeded,
          batchesIngested: seeded.batchesIngested,
        }),
      );
    }

    const publicApp = createPublicApp({
      reportError: (error) => {
        captureStormStatsError(error);
      },
      store,
      skinTextures,
      analyticsOrigin: bootstrap.analyticsOrigin,
      publicEnabled: () => behavior.value("publicEnabled"),
      redesignEnabled: () => behavior.value("redesignEnabled"),
      metrics,
      clientRoot,
      liveMapPresence,
      ...(bootstrap.ingestToken === undefined
        ? {}
        : { liveMapHmacSecret: bootstrap.ingestToken }),
      allowDevCors: bootstrap.environment !== "production",
    });

    const publicServer = Bun.serve({
      port,
      hostname,
      fetch: publicApp.fetch,
    });
    startedServers.push(publicServer);
    if (publicServer.port === undefined) {
      throw new Error("storm-stats public server did not bind a TCP port");
    }

    let adminServer: ReturnType<typeof Bun.serve> | undefined;
    if (bootstrap.adminPort !== undefined) {
      const staffApp = createStaffApp({
        reportError: (error) => {
          captureStormStatsError(error);
        },
        store,
        skinTextures,
        analyticsOrigin: bootstrap.analyticsOrigin,
        publicEnabled: () => behavior.value("publicEnabled"),
        redesignEnabled: () => behavior.value("redesignEnabled"),
        metrics,
        clientRoot,
      });
      adminServer = Bun.serve({
        port: bootstrap.adminPort,
        hostname,
        fetch: staffApp.fetch,
      });
      startedServers.push(adminServer);
      if (adminServer.port === undefined) {
        throw new Error("storm-stats admin server did not bind a TCP port");
      }
      console.warn(
        `storm-stats staff admin listening on :${String(adminServer.port)}`,
      );
    }

    const ownerPort = startOwnerListener(
      bootstrap.ownerPort,
      hostname,
      store,
      startedServers,
    );
    let ingestServer: ReturnType<typeof Bun.serve> | undefined;
    if (
      bootstrap.ingestPort !== undefined &&
      bootstrap.ingestToken !== undefined
    ) {
      const ingestApp = createIngestApp({
        reportError: (error) => {
          captureStormStatsError(error);
        },
        store,
        ingestToken: bootstrap.ingestToken,
        ingestEnabled: () => behavior.value("ingestEnabled"),
        staffRetentionMode: () =>
          readStaffRetentionMode({
            environmentStage: bootstrap.environment,
            flagsDisabled: !flagsInitialized,
          }),
        metrics,
        liveMapPresence,
      });
      ingestServer = Bun.serve({
        port: bootstrap.ingestPort,
        hostname,
        fetch: ingestApp.fetch,
      });
      startedServers.push(ingestServer);
      if (ingestServer.port === undefined) {
        throw new Error("storm-stats ingest server did not bind a TCP port");
      }
      console.warn(
        `storm-stats ingest listening on :${String(ingestServer.port)}`,
      );
    }

    console.warn(
      `storm-stats public listening on :${String(publicServer.port)}`,
    );

    return {
      port: publicServer.port,
      hostname: publicServer.hostname,
      adminPort: adminServer?.port,
      ownerPort,
      ingestPort: ingestServer?.port,
      store,
      metrics,
      async stop(closeActiveConnections?: boolean) {
        await Promise.all(
          startedServers.map((srv) => srv.stop(closeActiveConnections)),
        );
        if (flagsInitialized) {
          await shutdownStormStatsFlags();
        }
        store.close();
      },
    };
  } catch (error) {
    await Promise.all(startedServers.map((srv) => srv.stop(true)));
    if (flagsInitialized) {
      await shutdownStormStatsFlags();
    }
    store.close();
    throw error;
  }
}
