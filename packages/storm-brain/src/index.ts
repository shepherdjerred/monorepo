import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import * as Sentry from "@sentry/bun";
import { initServerTracing } from "@shepherdjerred/bugsink-config/otel";
import { privateServerErrorOptions } from "@shepherdjerred/bugsink-config/server";
import { flagValueKind } from "@shepherdjerred/feature-flags/flag-value-schemas.ts";
import { createBrainApp, createBrainLogger } from "./app.ts";
import { createBrain } from "./brain.ts";
import { loadBrainConfig } from "./config.ts";
import { initBrainFlags, shutdownBrainFlags } from "./flags.ts";
import { createBrainMetrics, createMetricsHandler } from "./metrics.ts";

const logger = createBrainLogger();
const tracing = initServerTracing({ serviceName: "storm-brain" });
Sentry.init(
  privateServerErrorOptions(
    Bun.env["ENVIRONMENT"] ?? "production",
    "Storm brain error (details redacted)",
  ),
);
const metrics = createBrainMetrics();
await initBrainFlags((message) => {
  logger.warn(`Feature flags failed to initialize: ${message}`);
}, metrics.featureFlags);

const config = await loadBrainConfig({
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
});

const app = createBrainApp(config, {
  brain,
  logger,
  metrics,
  reportError: (error, flow) => {
    Sentry.captureException(error, { tags: { flow } });
  },
});

const appServer = Bun.serve({ port: config.port, fetch: app.fetch });
const metricsServer = Bun.serve({
  port: config.metricsPort,
  fetch: createMetricsHandler(metrics.register),
});

logger.info("Storm brain listening", {
  decisionsModel: config.decisionsModel,
  metricsPort: metricsServer.port,
  model: config.model,
  port: appServer.port,
});

async function shutdown(): Promise<void> {
  await shutdownBrainFlags();
  await appServer.stop();
  await metricsServer.stop();
  await tracing.shutdown();
  await Sentry.close(2000);
}

process.on("SIGINT", () => {
  void shutdown();
});
process.on("SIGTERM", () => {
  void shutdown();
});
