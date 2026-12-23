import path from "node:path";
import { runWithServerErrors } from "@shepherdjerred/bugsink-config/server";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import {
  createBehaviorConfig,
  loadBootstrap,
  resolveRuntimeSecrets,
  type Bootstrap,
} from "./config.ts";
import {
  initializeObservability,
  reportError,
  shutdownObservability,
} from "./observability.ts";
import { createOrangeServerAnalytics } from "./server/analytics.ts";
import { createHnApps } from "./server/app.ts";
import { createLiveHnProxy } from "./server/hn-proxy/client.ts";
import { createFixtureHnProxy } from "./server/hn-proxy/fixture.ts";
import { createFixtureHnUpstream } from "./server/hn-upstream/fixture.ts";
import { createLiveHnUpstream } from "./server/hn-upstream/live.ts";
import { createHnMetrics } from "./server/metrics.ts";
import { MemoryHnStore } from "./server/store-memory.ts";
import { PrismaHnStore } from "./server/store-prisma.ts";
import type { HnStore } from "./server/store-types.ts";

function createStore(config: Bootstrap): HnStore {
  if (config.ORANGE_FIXTURE_MODE === "1") {
    return new MemoryHnStore();
  }
  if (config.DATABASE_URL === undefined) {
    if (config.ENVIRONMENT === "test" || config.ENVIRONMENT === "development") {
      return new MemoryHnStore();
    }
    throw new Error(
      "DATABASE_URL is required when ORANGE_FIXTURE_MODE is not 1",
    );
  }
  return new PrismaHnStore(config.DATABASE_URL);
}

await runWithServerErrors(async () => {
  const config = loadBootstrap();
  initializeObservability(config);

  const useFlags = config.FEATURE_FLAGS_MODE !== "disabled";
  if (useFlags) {
    await initFeatureFlags({
      onInitializationFailure: (message) => {
        console.warn(`orange feature flags initialization warning: ${message}`);
      },
    });
  }

  const behavior = createBehaviorConfig(useFlags);
  const secrets = resolveRuntimeSecrets(config);
  const analytics = createOrangeServerAnalytics({
    ingestUrl: config.ANALYTICS_INGEST_URL,
    siteKey: config.ANALYTICS_SITE_KEY,
    writeToken: config.ANALYTICS_WRITE_TOKEN,
    hmacKey: secrets.sessionHmacKey,
  });
  const metrics = createHnMetrics();
  const store = createStore(config);

  const isFixture = config.ORANGE_FIXTURE_MODE === "1";
  const fixtureUpstream = isFixture ? createFixtureHnUpstream() : null;
  const upstream =
    fixtureUpstream ??
    createLiveHnUpstream({
      onMetric: (source, ok, durationMs) => {
        const outcome = ok ? "ok" : "error";
        metrics.upstreamRequestsTotal.inc({ source, outcome });
        metrics.upstreamDurationSeconds.observe(
          { source, outcome },
          durationMs / 1000,
        );
      },
    });
  const proxy =
    fixtureUpstream === null
      ? createLiveHnProxy({
          onMetric: (action, outcome) => {
            metrics.proxyActionsTotal.inc({ action, outcome });
          },
        })
      : createFixtureHnProxy(fixtureUpstream);

  const clientDistDir = path.resolve(import.meta.dir, "../dist/client");
  const apps = createHnApps({
    store,
    upstream,
    proxy,
    behavior,
    secrets,
    publicOrigin: config.ORANGE_PUBLIC_ORIGIN,
    environment: config.ENVIRONMENT,
    clientDistDir,
    metrics,
    analytics,
    reportError,
  });

  const publicServer = Bun.serve({
    hostname: config.HOST,
    port: config.PORT,
    fetch: apps.publicApp.fetch,
  });
  const internalServer = Bun.serve({
    hostname: config.HOST,
    port: config.ORANGE_INTERNAL_PORT,
    fetch: apps.internalApp.fetch,
  });
  const metricsServer = Bun.serve({
    hostname: config.HOST,
    port: config.ORANGE_METRICS_PORT,
    fetch: apps.metricsApp.fetch,
  });

  console.warn(
    `orange listening on public=:${String(publicServer.port)} internal=:${String(internalServer.port)} metrics=:${String(metricsServer.port)}`,
  );

  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    await Promise.all([
      publicServer.stop(true),
      internalServer.stop(true),
      metricsServer.stop(true),
    ]);
    await store.close();
    await analytics.shutdown();
    if (useFlags) {
      await shutdownFeatureFlags();
    }
    await shutdownObservability();
  };

  process.once("SIGTERM", () => {
    void shutdown();
  });
  process.once("SIGINT", () => {
    void shutdown();
  });
});
