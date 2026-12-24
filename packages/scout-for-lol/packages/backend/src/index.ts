import "@shepherdjerred/llm-runtime/take-workload-keys";
import { temporalCallGraphTracing } from "#src/config/dynamic.ts";
import { prepareScoutServerError } from "#src/bugsink-filters.ts";
import configuration from "#src/configuration.ts";
import { evidenceRecoveryEnabled } from "#src/evidence/recovery-gate.ts";
import { createLogger } from "#src/logger.ts";
import { featureFlagMetrics } from "#src/metrics/platform/feature-flags.ts";
import { initializeTracing } from "#src/observability/tracing.ts";
import { startScoutRuntime } from "#src/runtime/boot.ts";
import { scoutRuntimeSubsystems } from "#src/runtime/subsystems.ts";
import "@scout-for-lol/backend/metrics/index.ts";
import * as Sentry from "@sentry/bun";
import { bugsinkServerOptions } from "@shepherdjerred/bugsink-config/server";

const logger = createLogger("app");

logger.info("🚀 Starting Scout for LoL backend application");
logger.info(`📦 Version: ${configuration.version}`);
logger.info(`🔧 Environment: ${configuration.environment}`);
logger.info(`🌐 Git SHA: ${configuration.gitSha}`);
logger.info(`🔌 Port: ${configuration.port.toString()}`);
logger.info(`🎛️  Runtime role: ${configuration.runtimeRole}`);

// S3 (SeaweedFS) is the canonical raw match/prematch/timeline store — a missing
// bucket in beta/prod means every ingest silently no-ops and loses data
// forever. Fail fast at boot rather than at notification time. The per-call
// helpers keep their graceful no-op so dev/test still run without a bucket.
if (
  (configuration.environment === "beta" ||
    configuration.environment === "prod") &&
  configuration.s3BucketName === undefined
) {
  throw new Error(
    `S3_BUCKET_NAME is required in ${configuration.environment} — S3 is the canonical raw store; refusing to start without it.`,
  );
}

if (
  configuration.bugsinkDsn !== undefined &&
  configuration.bugsinkDsn.length > 0
) {
  logger.info("🔍 Initializing Bugsink error tracking");
  Sentry.init({
    ...bugsinkServerOptions({
      dsn: configuration.bugsinkDsn,
      environment: configuration.environment,
      // `VERSION` is baked into the image at build: the CI release number
      // (e.g. "1016115"), so Bugsink groups events per release.
      release: configuration.version,
    }),
    // Scout's NodeSDK owns the global OpenTelemetry providers. The Sentry SDK remains
    // responsible for error tracking without attempting a second registration.
    enableOpenTelemetrySetup: false,
    // Drop expected noise (Riot upstream 5xx, boundary Riot-ID validation),
    // attach active Temporal Activity tags, and apply the shared scrubber and
    // OTel trace linkage before events leave the SDK.
    beforeSend: prepareScoutServerError,
  });
  logger.info("✅ Bugsink initialized successfully");
} else {
  logger.info("⚠️  Bugsink DSN not configured, error tracking disabled");
}

// Initialize metrics (must be imported early to set up metrics collection)
logger.info("📊 Initializing metrics system");

// Fail before the HTTP health server or Discord bot starts if the Data Dragon
// assets are unavailable.
logger.info("🖼️  Validating startup assets before starting runtime services");
// Before the HTTP server and the Discord gateway: guild command registration
// reads the explore allowlist, and it must see a resolved value. Seeded with
// the env-derived values, so an unreachable Flags service changes nothing.
const { initializeDynamicConfig } = await import("#src/config/dynamic.ts");
await initializeDynamicConfig({
  seed: {
    exploreGuildAllowlist: configuration.exploreGuildAllowlist,
    exploreQuotaLimits: configuration.exploreQuotaLimits,
    llmHourlyTokenBudget: configuration.llmHourlyTokenBudget,
    llmDailyTokenBudget: configuration.llmDailyTokenBudget,
    reportAiModel: configuration.reportAiModel ?? "gpt-6.1-sol",
    exploreModel: configuration.exploreModel,
    featureTipPercent: configuration.featureTipPercent,
    featureTipCooldownHours: configuration.featureTipCooldownHours,
    // Flag-only, so there is no env-derived value: seed the definition's
    // default, which is the pre-flag behaviour.
    temporalCallGraphTracing: false,
  },
  metrics: featureFlagMetrics,
});

initializeTracing({
  domain: "scout",
  environment: configuration.environment,
  namespace: configuration.temporalNamespace,
  taskQueue: `scout-${configuration.environment}-workflows`,
  workerRole: "scout-backend",
});
logger.info("Temporal call-graph tracing boot decision resolved", {
  enabled: temporalCallGraphTracing(),
});
logger.info("Evidence recovery boot decision resolved", {
  enabled: evidenceRecoveryEnabled(),
});

const { runtimeRole } = configuration;
const runtime = await startScoutRuntime(
  runtimeRole,
  scoutRuntimeSubsystems(runtimeRole),
  configuration.environment,
);

logger.info("✅ Backend application startup complete");

// Handle graceful shutdown. The drain order is the role's, derived from the
// same capability table as its boot order (see `runtime/plan.ts`).
let shutdownStarted = false;
const gracefullyShutdown = (signal: "SIGINT" | "SIGTERM"): void => {
  if (shutdownStarted) return;
  shutdownStarted = true;
  logger.info(`🛑 Received ${signal}, shutting down gracefully`);
  void (async () => {
    await runtime.shutdown();
    process.exit(0);
  })();
};

process.on("SIGTERM", () => {
  gracefullyShutdown("SIGTERM");
});

process.on("SIGINT", () => {
  gracefullyShutdown("SIGINT");
});

// Handle unhandled promise rejections
process.on("unhandledRejection", (reason, promise) => {
  logger.error("❌ Unhandled Promise Rejection:", reason);
  logger.error("Promise:", promise);
  Sentry.captureException(reason);

  // Track unhandled errors in metrics
  void (async () => {
    try {
      const metrics = await import("./metrics/index.js");
      metrics.unhandledErrorsTotal.inc({ error_type: "unhandled_rejection" });
    } catch {
      // Ignore if metrics module fails to import
    }
  })();
});

// Handle uncaught exceptions
process.on("uncaughtException", (error) => {
  logger.error("❌ Uncaught Exception:", error);
  Sentry.captureException(error);

  // Track unhandled errors in metrics
  void (async () => {
    try {
      const metrics = await import("./metrics/index.js");
      metrics.unhandledErrorsTotal.inc({ error_type: "uncaught_exception" });
    } catch {
      // Ignore if metrics module fails to import
    }
  })();

  process.exit(1);
});
