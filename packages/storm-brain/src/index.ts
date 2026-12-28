import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import * as Sentry from "@sentry/bun";
import { initServerTracing } from "@shepherdjerred/bugsink-config/otel";
import { flagValueKind } from "@shepherdjerred/feature-flags/flag-value-schemas.ts";
import {
  providerCredentialsFromEnv,
  type ProviderCredentials,
} from "@shepherdjerred/llm-runtime";
import { createBrainApp, createBrainLogger } from "./app.ts";
import { createBrain } from "./brain.ts";
import { loadBrainConfig } from "./config.ts";
import { createBrainErrorOptions } from "./error-reporting.ts";
import { initBrainFlags, shutdownBrainFlags } from "./flags.ts";
import { createBrainMetrics, createMetricsHandler } from "./metrics.ts";
import {
  SMOKE_CREDENTIALS,
  SMOKE_ENVIRONMENT,
  probeListeners,
} from "./smoke.ts";

async function start(
  source: Readonly<Record<string, string | undefined>>,
  credentials: ProviderCredentials = providerCredentialsFromEnv(source),
): Promise<() => Promise<void>> {
  const logger = createBrainLogger();
  const tracing = initServerTracing({ serviceName: "storm-brain" });
  Sentry.init(createBrainErrorOptions(source["ENVIRONMENT"] ?? "production"));
  const metrics = createBrainMetrics();
  await initBrainFlags(
    (message) => {
      logger.warn(`Feature flags failed to initialize: ${message}`);
    },
    metrics.featureFlags,
    source,
  );

  const config = await loadBrainConfig({
    environment: source,
    flagSource: createFlagConfigSource({
      targetingKey: "storm-brain",
      kinds: {
        model: flagValueKind("storm-brain-model"),
        decisionsModel: flagValueKind("storm-brain-decisions-model"),
      },
    }),
  });
  const brain = createBrain({
    model: config.model,
    decisionsModel: config.decisionsModel,
    timeoutMs: config.llmTimeoutMs,
    credentials,
  });

  const app = createBrainApp(config, {
    brain,
    logger,
    metrics,
    reportError: (error, flow) => {
      Sentry.captureException(error, {
        tags: { flow, operation: flow, service: "storm-brain" },
      });
    },
  });

  const hostname = source["HOST"];
  const appServer = Bun.serve({
    ...(hostname === undefined ? {} : { hostname }),
    port: config.port,
    fetch: app.fetch,
  });
  const metricsServer = Bun.serve({
    ...(hostname === undefined ? {} : { hostname }),
    port: config.metricsPort,
    fetch: createMetricsHandler(metrics.register),
  });

  logger.info("Storm brain listening", {
    decisionsModel: config.decisionsModel,
    metricsPort: metricsServer.port,
    model: config.model,
    port: appServer.port,
  });

  return async () => {
    await shutdownBrainFlags();
    await appServer.stop(true);
    await metricsServer.stop(true);
    await tracing.shutdown();
    await Sentry.close(2000);
  };
}

if (process.argv.includes("--smoke")) {
  const stop = await start(SMOKE_ENVIRONMENT, SMOKE_CREDENTIALS);
  try {
    await probeListeners();
  } finally {
    await stop();
  }
  process.stdout.write("storm-brain smoke passed\n");
} else {
  const stop = await start(Bun.env);
  process.once("SIGINT", () => {
    void stop();
  });
  process.once("SIGTERM", () => {
    void stop();
  });
}
