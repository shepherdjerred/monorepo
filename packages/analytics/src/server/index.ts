import { createIngestRateLimiter } from "#domain/rate-limit.ts";
import { reportConsoleError } from "@shepherdjerred/console-server";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import {
  analyticsBehaviorConfig,
  BootstrapSchema,
  DEFAULT_TRACKER_BUNDLE_PATH,
  loadSitesCatalog,
} from "#infrastructure/config.ts";
import { createAnalyticsMetrics } from "#infrastructure/metrics.ts";
import {
  createDatabaseHandle,
  createPrismaAnalyticsRepository,
} from "#infrastructure/prisma/prisma-repository.ts";
import { createAdminServer, type AdminServerDeps } from "./admin-app.ts";
import { createIngestApp } from "./ingest-app.ts";

/** The flags the admin listener asks about on each request. */
export function adminFlags(behavior: {
  readonly value: (
    name: "sqlExplorerEnabled" | "consoleCaptureEnabled",
  ) => Promise<boolean>;
}): Pick<AdminServerDeps, "sqlExplorerEnabled" | "consoleCaptureEnabled"> {
  return {
    sqlExplorerEnabled: () => behavior.value("sqlExplorerEnabled"),
    consoleCaptureEnabled: () => behavior.value("consoleCaptureEnabled"),
  };
}

export async function startAnalyticsService(): Promise<void> {
  const config = BootstrapSchema.parse(Bun.env);
  const flagsEnabled =
    config.FEATURE_FLAGS_MODE !== undefined &&
    config.FEATURE_FLAGS_MODE !== "disabled";
  if (flagsEnabled) {
    await initFeatureFlags({ environment: Bun.env });
  }
  const catalog = await loadSitesCatalog(config.ANALYTICS_SITES_CONFIG_PATH);
  const behavior = analyticsBehaviorConfig({ flagsEnabled, env: Bun.env });
  const metrics = createAnalyticsMetrics();
  const dailyRowLimit = await behavior.value("dailyRowLimit");
  const rateLimiter = createIngestRateLimiter({
    dailyRowLimit,
    now: () => Date.now(),
  });

  const repo = createPrismaAnalyticsRepository(
    createDatabaseHandle(config.DATABASE_URL),
  );

  let ingestServer: Bun.Server<undefined> | undefined;

  const adminServer = createAdminServer({
    repo,
    metrics,
    internalToken: config.ANALYTICS_INTERNAL_TOKEN,
    ...adminFlags(behavior),
    ...(config.ANALYTICS_CLIENT_ROOT === undefined
      ? {}
      : { clientRoot: config.ANALYTICS_CLIENT_ROOT }),
    hostname: config.HOST,
    port: config.PORT,
    onShutdown: async () => {
      if (ingestServer !== undefined) {
        await ingestServer.stop();
      }
      if (flagsEnabled) {
        await shutdownFeatureFlags();
      }
      await repo.close();
    },
  });

  const adminListening = adminServer.start();

  if (config.ANALYTICS_INGEST_PORT !== undefined) {
    const ingestApp = createIngestApp({
      reportError: reportConsoleError,
      repo,
      catalog,
      ingestEnabled: () => behavior.value("ingestEnabled"),
      rateLimiter,
      metrics,
      trackerBundlePath:
        config.ANALYTICS_TRACKER_BUNDLE_PATH ?? DEFAULT_TRACKER_BUNDLE_PATH,
    });
    ingestServer = Bun.serve({
      hostname: config.HOST,
      port: config.ANALYTICS_INGEST_PORT,
      fetch: ingestApp.fetch,
    });
  }

  console.warn(
    JSON.stringify({
      level: "info",
      message: "analytics_started",
      host: config.HOST,
      port: adminListening.port,
      ingestPort: ingestServer?.port ?? null,
      storage: "postgres",
    }),
  );

  if (catalog.sites.length > 0) {
    void (async () => {
      try {
        const inserted = await repo.seedSites(
          catalog.sites.map((site) => ({
            siteKey: site.key,
            hostname: site.hostname,
            aliases: site.aliases ?? [],
            writeToken:
              config.ANALYTICS_INGEST_TOKEN ??
              catalog.projectToken ??
              `analytics-${site.key}`,
          })),
        );
        console.warn(
          JSON.stringify({
            level: "info",
            message: "analytics_sites_seeded",
            inserted,
          }),
        );
      } catch (error) {
        reportConsoleError(error);
        console.warn(
          JSON.stringify({
            level: "warn",
            message: "analytics_sites_seed_failed",
            error: error instanceof Error ? error.message : "unknown",
          }),
        );
      }
    })();
  }
}

if (import.meta.main) {
  await startAnalyticsService();
}
