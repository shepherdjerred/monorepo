import path from "node:path";
import { runWithServerErrors } from "@shepherdjerred/errors-config/server";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { runCliPrismaMigrations } from "@shepherdjerred/prisma-migrator";
import { renderOrangeRoute } from "./client/entry-server.tsx";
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
import { createCategorizer } from "./server/categorizer/service.ts";
import {
  createGatewayEvaluator,
  fixtureEvaluator,
} from "./server/categorizer/evaluator.ts";
import {
  createFixtureContentResolver,
  createLiveContentResolver,
} from "./server/content-resolver/index.ts";
import { createHnApps } from "./server/app.ts";
import { createLiveHnProxy } from "./server/hn-proxy/client.ts";
import { createFixtureHnProxy } from "./server/hn-proxy/fixture.ts";
import { createFixtureHnUpstream } from "./server/hn-upstream/fixture.ts";
import { createLiveHnUpstream } from "./server/hn-upstream/live.ts";
import { createHnMetrics } from "./server/metrics.ts";
import { MemoryHnStore } from "./server/store-memory.ts";
import { PrismaHnStore } from "./server/store-prisma.ts";
import type { HnStore } from "./server/store-types.ts";
import type { PredicateEvaluator } from "./server/categorizer/evaluator.ts";
import type { HnMetrics } from "./server/metrics.ts";
import { resolveOrangeMigrationsDir, runOrangeSmoke } from "./smoke.ts";

function createEvaluator(
  config: Bootstrap,
  metrics: HnMetrics,
): PredicateEvaluator | null {
  if (config.ORANGE_FIXTURE_MODE === "1") return fixtureEvaluator;
  const url = config.LLM_GATEWAY_URL;
  const apiKey = config.LLM_GATEWAY_API_KEY;
  if (url !== undefined && apiKey !== undefined) {
    return createGatewayEvaluator({
      gateway: { url, apiKey, caller: config.LLM_GATEWAY_CALLER },
      metricsRegister: metrics.register,
    });
  }
  if (config.ENVIRONMENT === "production") {
    throw new Error("LLM_GATEWAY_URL and LLM_GATEWAY_API_KEY are required");
  }
  return null;
}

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

async function startOrangeMain(): Promise<void> {
  await runWithServerErrors(async () => {
    const config = loadBootstrap();
    initializeObservability(config);

    const useFlags = config.FEATURE_FLAGS_MODE !== "disabled";
    if (useFlags) {
      await initFeatureFlags({
        onInitializationFailure: (message) => {
          console.warn(
            `orange feature flags initialization warning: ${message}`,
          );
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

    const categorizer = createCategorizer({
      store,
      upstream,
      behavior,
      resolver: isFixture
        ? createFixtureContentResolver()
        : createLiveContentResolver(),
      evaluate: createEvaluator(config, metrics),
      metrics,
      reportError,
    });
    // Signed-out filters need the preset rows before the first cycle has run.
    await store.ensurePresetCategoryRules();
    if (isFixture) await categorizer.runCycle();

    const configuredClientRoot = Bun.env["ORANGE_CLIENT_ROOT"]?.trim();
    const clientDistDir =
      configuredClientRoot !== undefined && configuredClientRoot.length > 0
        ? path.resolve(configuredClientRoot)
        : path.resolve(import.meta.dir, "../dist/client");
    const apps = createHnApps({
      store,
      upstream,
      proxy,
      behavior,
      categorizer,
      secrets,
      publicOrigin: config.ORANGE_PUBLIC_ORIGIN,
      environment: config.ENVIRONMENT,
      clientDistDir,
      metrics,
      analytics,
      renderRoute: renderOrangeRoute,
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
      await categorizer.stop();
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
}

if (process.argv.includes("--smoke")) {
  const clientRoot = Bun.env["ORANGE_CLIENT_ROOT"]?.trim();
  await runOrangeSmoke(
    resolveOrangeMigrationsDir(),
    clientRoot !== undefined && clientRoot.length > 0 ? clientRoot : undefined,
  );
} else if (process.argv.includes("--migrate")) {
  await runCliPrismaMigrations({
    serviceName: "orange",
    migrationsDir: resolveOrangeMigrationsDir(),
  });
} else {
  await startOrangeMain();
}
