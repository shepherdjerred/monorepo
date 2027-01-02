import path from "node:path";
import {
  assertMigrationsPresent,
  resolveMigrationsDir,
} from "@shepherdjerred/prisma-migrator";
import { createBehaviorConfig, resolveRuntimeSecrets } from "./config.ts";
import { createOrangeServerAnalytics } from "./server/analytics.ts";
import { createHnApps } from "./server/app.ts";
import { createFixtureCategorizer } from "./server/categorizer/fixture.ts";
import { createFixtureHnProxy } from "./server/hn-proxy/fixture.ts";
import { createFixtureHnUpstream } from "./server/hn-upstream/fixture.ts";
import { createHnMetrics } from "./server/metrics.ts";
import { MemoryHnStore } from "./server/store-memory.ts";
import { PrismaHnStore } from "./server/store-prisma.ts";

const SMOKE_DATABASE_URL = "postgresql://smoke:smoke@127.0.0.1:15432/orange";

async function verifySurfaces(
  publicOrigin: string,
  internalOrigin: string,
  metricsOrigin: string,
): Promise<void> {
  const [publicHealth, internalHealth, metricsHealth] = await Promise.all([
    fetch(`${publicOrigin}/healthz`, { signal: AbortSignal.timeout(5000) }),
    fetch(`${internalOrigin}/healthz`, { signal: AbortSignal.timeout(5000) }),
    fetch(`${metricsOrigin}/healthz`, { signal: AbortSignal.timeout(5000) }),
  ]);
  if (!publicHealth.ok || !internalHealth.ok || !metricsHealth.ok) {
    throw new Error("orange /healthz check failed on one or more listeners");
  }

  const page = await fetch(`${publicOrigin}/`, {
    signal: AbortSignal.timeout(5000),
  });
  const html = await page.text();
  if (!page.ok || !html.includes('<div id="root">')) {
    throw new Error("orange public listener did not serve built HTML shell");
  }
  const asset = /src="([^"]+\.js)"/u.exec(html)?.[1];
  if (asset === undefined) {
    throw new Error("orange HTML shell missing JS bundle script");
  }
  const assetRes = await fetch(new URL(asset, page.url), {
    signal: AbortSignal.timeout(5000),
  });
  if (!assetRes.ok) {
    throw new Error("orange JS bundle returned non-200");
  }
  const publicMetrics = await fetch(`${publicOrigin}/metrics`, {
    signal: AbortSignal.timeout(5000),
  });
  if (publicMetrics.status !== 404) {
    throw new Error(
      `Expected /metrics on public listener to return 404, got ${String(publicMetrics.status)}`,
    );
  }
  const unauthInternal = await fetch(
    `${internalOrigin}/internal/trpc/snapshot.run`,
    { method: "POST", signal: AbortSignal.timeout(5000) },
  );
  if (unauthInternal.status !== 401) {
    throw new Error(
      `Expected unauthenticated internal RPC to return 401, got ${String(unauthInternal.status)}`,
    );
  }
  const metrics = await fetch(`${metricsOrigin}/metrics`, {
    signal: AbortSignal.timeout(5000),
  });
  const metricsText = await metrics.text();
  if (!metrics.ok || !metricsText.includes("orange_http_requests_total")) {
    throw new Error(
      "orange metrics listener missing expected Prometheus metrics",
    );
  }
}

export async function runOrangeSmoke(
  migrationsDir: string,
  clientRoot?: string,
): Promise<void> {
  const migrationCount = await assertMigrationsPresent(migrationsDir);
  // Exercise Prisma client + pg adapter wiring in the compiled binary.
  const prismaStore = new PrismaHnStore(SMOKE_DATABASE_URL);
  const store = new MemoryHnStore();
  const behavior = createBehaviorConfig(false);
  const secrets = resolveRuntimeSecrets({
    HOST: "127.0.0.1",
    PORT: 0,
    ORANGE_INTERNAL_PORT: 0,
    ORANGE_METRICS_PORT: 0,
    ORANGE_PUBLIC_ORIGIN: "http://127.0.0.1",
    ENVIRONMENT: "test",
    ORANGE_FIXTURE_MODE: "1",
    FEATURE_FLAGS_MODE: "disabled",
    FLAGS_DEPLOYMENT: "orange/test",
    ANALYTICS_SITE_KEY: "orange",
    LLM_GATEWAY_CALLER: "orange",
  });
  const analytics = createOrangeServerAnalytics({
    ingestUrl: undefined,
    siteKey: "orange",
    writeToken: undefined,
    hmacKey: secrets.sessionHmacKey,
  });
  const metrics = createHnMetrics();
  const upstream = createFixtureHnUpstream();
  const proxy = createFixtureHnProxy(upstream);
  const categorizer = createFixtureCategorizer({
    store,
    upstream,
    behavior,
    metrics,
  });
  await store.ensurePresetCategoryRules();
  await categorizer.runCycle();

  const clientDistDir =
    clientRoot ?? path.resolve(import.meta.dir, "../dist/client");
  const apps = createHnApps({
    store,
    upstream,
    proxy,
    behavior,
    categorizer,
    secrets,
    publicOrigin: "http://127.0.0.1",
    environment: "test",
    clientDistDir,
    metrics,
    analytics,
    reportError: () => {
      /* unused in smoke */
    },
  });

  const publicServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: apps.publicApp.fetch,
  });
  const internalServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: apps.internalApp.fetch,
  });
  const metricsServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: apps.metricsApp.fetch,
  });

  try {
    await verifySurfaces(
      `http://127.0.0.1:${String(publicServer.port)}`,
      `http://127.0.0.1:${String(internalServer.port)}`,
      `http://127.0.0.1:${String(metricsServer.port)}`,
    );
  } finally {
    await Promise.all([
      publicServer.stop(true),
      internalServer.stop(true),
      metricsServer.stop(true),
    ]);
    await categorizer.stop();
    await store.close();
    await prismaStore.close();
    await analytics.shutdown();
  }

  process.stdout.write(
    `orange smoke passed (${String(migrationCount)} migrations)\n`,
  );
}

export function resolveOrangeMigrationsDir(): string {
  return resolveMigrationsDir(
    "ORANGE_MIGRATIONS_DIR",
    path.resolve(import.meta.dir, "../prisma/migrations"),
  );
}

if (import.meta.main) {
  const clientRoot = Bun.env["ORANGE_CLIENT_ROOT"]?.trim();
  await runOrangeSmoke(
    resolveOrangeMigrationsDir(),
    clientRoot !== undefined && clientRoot.length > 0 ? clientRoot : undefined,
  );
}
