import path from "node:path";
import { verifyConsoleSpaSmoke } from "@shepherdjerred/console-server";
import {
  assertMigrationsPresent,
  resolveMigrationsDir,
} from "@shepherdjerred/prisma-migrator";
import { createIngestRateLimiter } from "#domain/rate-limit.ts";
import {
  DEFAULT_TRACKER_BUNDLE_PATH,
  loadSitesCatalog,
} from "#infrastructure/config.ts";
import { createAnalyticsMetrics } from "#infrastructure/metrics.ts";
import {
  createDatabaseHandle,
  createPrismaAnalyticsRepository,
} from "#infrastructure/prisma/prisma-repository.ts";
import { createAdminServer } from "./admin-app.ts";
import { createIngestApp } from "./ingest-app.ts";

const SMOKE_DATABASE_URL = "postgresql://smoke:smoke@127.0.0.1:15432/analytics";

export type AnalyticsSmokeOptions = {
  readonly migrationsDir: string;
  readonly clientRoot?: string;
  readonly sitesConfigPath?: string;
  readonly trackerBundlePath?: string;
};

export async function runAnalyticsSmoke(
  options: AnalyticsSmokeOptions,
): Promise<void> {
  const migrationCount = await assertMigrationsPresent(options.migrationsDir);
  const catalog = await loadSitesCatalog(options.sitesConfigPath);
  const metrics = createAnalyticsMetrics();
  const rateLimiter = createIngestRateLimiter({
    dailyRowLimit: 250_000,
    now: () => Date.now(),
  });
  const repo = createPrismaAnalyticsRepository(
    createDatabaseHandle(SMOKE_DATABASE_URL),
  );

  const ingestServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: createIngestApp({
      repo,
      catalog,
      ingestEnabled: () => Promise.resolve(true),
      rateLimiter,
      metrics,
      trackerBundlePath:
        options.trackerBundlePath ?? DEFAULT_TRACKER_BUNDLE_PATH,
    }).fetch,
  });

  const adminServer = createAdminServer({
    repo,
    metrics,
    sqlExplorerEnabled: () => Promise.resolve(true),
    consoleCaptureEnabled: () => Promise.resolve(true),
    ...(options.clientRoot === undefined
      ? {}
      : { clientRoot: options.clientRoot }),
    hostname: "127.0.0.1",
    port: 0,
  });

  const adminPort = adminServer.start({ handleSignals: false }).port;
  const ingestPort = ingestServer.port;
  try {
    const [, ingestHealth, trackerScript] = await Promise.all([
      verifyConsoleSpaSmoke({
        origin: `http://127.0.0.1:${String(adminPort)}`,
      }),
      fetch(`http://127.0.0.1:${String(ingestPort)}/healthz`, {
        signal: AbortSignal.timeout(5000),
      }),
      fetch(`http://127.0.0.1:${String(ingestPort)}/t.js`, {
        signal: AbortSignal.timeout(5000),
      }),
    ]);
    if (!ingestHealth.ok) {
      throw new Error(
        `Smoke ingest /healthz failed with status ${String(ingestHealth.status)}`,
      );
    }
    const scriptBody = await trackerScript.text();
    if (
      !trackerScript.ok ||
      trackerScript.headers.get("cross-origin-resource-policy") !==
        "cross-origin" ||
      !scriptBody.includes("sjAnalytics")
    ) {
      throw new Error(
        `Smoke /t.js failed (status ${String(trackerScript.status)})`,
      );
    }
  } finally {
    await adminServer.stop();
    await ingestServer.stop();
    await repo.close();
  }

  process.stdout.write(
    `analytics smoke passed (${String(migrationCount)} migrations)\n`,
  );
}

export function resolveAnalyticsMigrationsDir(): string {
  return resolveMigrationsDir(
    "ANALYTICS_MIGRATIONS_DIR",
    path.resolve(import.meta.dir, "../../prisma/migrations"),
  );
}
