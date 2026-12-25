import path from "node:path";
import {
  DATABASE_URL_REQUIRED_MESSAGE,
  loadSitesCatalog,
} from "#infrastructure/config.ts";
import { buildConsoleTelemetryRows } from "#infrastructure/memory/fixture-console-telemetry.ts";
import { seedAnalyticsFixture } from "#infrastructure/memory/fixture-seed.ts";
import { createInMemoryAnalyticsRepository } from "#infrastructure/memory/in-memory-repository.ts";
import { createAnalyticsMetrics } from "#infrastructure/metrics.ts";
import {
  createDatabaseHandle,
  createPrismaAnalyticsRepository,
} from "#infrastructure/prisma/prisma-repository.ts";
import { DEFAULT_ADMIN_PORT } from "#shared/ingest-contract.ts";
import { createAdminServer } from "./admin-app.ts";
import { createIngestApp } from "./ingest-app.ts";

const packageRoot = path.resolve(import.meta.dir, "../..");
const args = new Set(Bun.argv.slice(2));
const useFixture =
  args.has("--fixture") || Bun.env["ANALYTICS_FIXTURE"] === "1";

function requireDatabaseUrl(): string {
  const databaseUrl = Bun.env["DATABASE_URL"]?.trim();
  if (databaseUrl === undefined || databaseUrl === "") {
    throw new Error(DATABASE_URL_REQUIRED_MESSAGE);
  }
  return databaseUrl;
}

const host = Bun.env["HOST"]?.trim() ?? "127.0.0.1";
const portRaw = Bun.env["PORT"]?.trim();
const port =
  portRaw === undefined || portRaw === ""
    ? DEFAULT_ADMIN_PORT
    : Number.parseInt(portRaw, 10);
const ingestPortRaw = Bun.env["ANALYTICS_INGEST_PORT"]?.trim();
const ingestPort =
  ingestPortRaw === undefined || ingestPortRaw === ""
    ? undefined
    : Number.parseInt(ingestPortRaw, 10);

const catalog = await loadSitesCatalog(Bun.env["ANALYTICS_SITES_CONFIG_PATH"]);
const repo = useFixture
  ? createInMemoryAnalyticsRepository()
  : createPrismaAnalyticsRepository(createDatabaseHandle(requireDatabaseUrl()));

if (useFixture) {
  const seeded = await seedAnalyticsFixture(repo, { catalog });
  await repo.recordConsoleTelemetry(buildConsoleTelemetryRows(new Date()));
  console.warn(
    JSON.stringify({
      level: "info",
      message: "analytics_fixture_seeded",
      ...seeded,
    }),
  );
} else if (catalog.sites.length > 0) {
  await repo.seedSites(
    catalog.sites.map((site) => ({
      siteKey: site.key,
      hostname: site.hostname,
      aliases: site.aliases ?? [],
      writeToken: catalog.projectToken ?? `dev-${site.key}`,
    })),
  );
}

const metrics = createAnalyticsMetrics();
let ingestServer: Bun.Server<undefined> | undefined;
let viteProcess: ReturnType<typeof Bun.spawn> | undefined;

const adminServer = createAdminServer({
  consoleCaptureEnabled: () => Promise.resolve(true),
  repo,
  metrics,
  internalToken: Bun.env["ANALYTICS_INTERNAL_TOKEN"] ?? "dev-internal-token",
  hostname: host,
  port,
  onShutdown: async () => {
    if (viteProcess !== undefined) {
      viteProcess.kill();
      await viteProcess.exited;
    }
    if (ingestServer !== undefined) {
      await ingestServer.stop();
    }
    await repo.close();
  },
});

const listening = adminServer.start();

if (ingestPort !== undefined) {
  const ingestApp = createIngestApp({
    repo,
    catalog,
    metrics,
    trackerBundlePath: Bun.env["ANALYTICS_TRACKER_BUNDLE_PATH"],
  });
  ingestServer = Bun.serve({
    hostname: host,
    port: ingestPort,
    fetch: ingestApp.fetch,
  });
}

console.warn(
  JSON.stringify({
    level: "info",
    message: "analytics_dev_started",
    adminUrl: `http://${host}:${String(listening.port)}`,
    ingestPort: ingestServer?.port ?? null,
    storage: useFixture ? "fixture-memory" : "postgres",
  }),
);

if (Bun.env["ANALYTICS_NO_VITE"] !== "1" && !args.has("--no-vite")) {
  viteProcess = Bun.spawn(["bunx", "--no-install", "vite"], {
    cwd: packageRoot,
    env: Bun.env,
    stdout: "inherit",
    stderr: "inherit",
    windowsHide: true,
  });
}
