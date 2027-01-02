import path from "node:path";
import { verifyConsoleSpaSmoke } from "@shepherdjerred/console-server";
import {
  loadMigrationsFromDir,
  resolveMigrationsDir,
} from "@shepherdjerred/prisma-migrator";
import { createIngestRateLimiter } from "#domain/rate-limit.ts";
import {
  createDatabase,
  createPrismaErrorsRepository,
} from "#infrastructure/db.ts";
import { createErrorsMetrics } from "#infrastructure/telemetry.ts";
import { createTrackerIssueClient } from "#infrastructure/tracker-client.ts";
import { createAdminServer } from "#server/admin-app.ts";
import { createIngestApp } from "#server/ingest-app.ts";

const SMOKE_DATABASE_URL = "postgresql://smoke:smoke@127.0.0.1:15432/errors";

export async function runErrorsSmoke(
  migrationsDir: string,
  clientRoot?: string,
): Promise<void> {
  const migrations = await loadMigrationsFromDir(migrationsDir);
  if (migrations.length === 0) {
    throw new Error(`No Prisma migrations found in ${migrationsDir}`);
  }

  const metrics = createErrorsMetrics();
  const repo = createPrismaErrorsRepository(
    createDatabase(SMOKE_DATABASE_URL),
    {
      publicIngestOrigin: "http://127.0.0.1",
      consolePublicOrigin: "http://127.0.0.1",
    },
  );
  const trackerClient = createTrackerIssueClient({
    apiUrl: "http://127.0.0.1:17351",
    publicUrl: "http://127.0.0.1:17351",
  });
  const sharedRateLimiter = createIngestRateLimiter();

  const ingestServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: createIngestApp({
      repo,
      ingestEnabled: () => Promise.resolve(true),
      rateLimiter: sharedRateLimiter,
      metrics,
    }).fetch,
  });

  const adminServer = createAdminServer({
    repo,
    trackerClient,
    trackerCreationEnabled: () => Promise.resolve(false),
    ingestEnabled: () => Promise.resolve(true),
    rateLimiter: sharedRateLimiter,
    metrics,
    consolePublicOrigin: "http://127.0.0.1",
    ...(clientRoot === undefined ? {} : { clientRoot }),
    hostname: "127.0.0.1",
    port: 0,
    onShutdown: async () => {
      await ingestServer.stop();
      await repo.close();
    },
  });

  const adminListener = adminServer.start({ handleSignals: false });
  try {
    const adminOrigin = `http://127.0.0.1:${String(adminListener.port)}`;
    const ingestOrigin = `http://127.0.0.1:${String(ingestServer.port)}`;

    const [ingestHealth, adminOnIngest] = await Promise.all([
      fetch(`${ingestOrigin}/healthz`, { signal: AbortSignal.timeout(5000) }),
      fetch(`${ingestOrigin}/api/v1/projects`, {
        signal: AbortSignal.timeout(5000),
      }),
    ]);
    if (!ingestHealth.ok) {
      throw new Error(
        `Smoke ingest /healthz failed with status ${String(ingestHealth.status)}`,
      );
    }
    if (adminOnIngest.status !== 404) {
      throw new Error(
        `Expected 404 for /api/v1/projects on ingest port, got ${String(adminOnIngest.status)}`,
      );
    }

    await verifyConsoleSpaSmoke({ origin: adminOrigin });
  } finally {
    await adminServer.stop();
  }

  process.stdout.write(
    `errors smoke passed (${String(migrations.length)} migrations)\n`,
  );
}

export function resolveErrorsMigrationsDir(): string {
  return resolveMigrationsDir(
    "ERRORS_MIGRATIONS_DIR",
    path.resolve(import.meta.dir, "../../prisma/migrations"),
  );
}
