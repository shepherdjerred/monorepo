import path from "node:path";
import { verifyConsoleSpaSmoke } from "@shepherdjerred/console-server";
import {
  assertMigrationsPresent,
  resolveMigrationsDir,
} from "@shepherdjerred/prisma-migrator";
import {
  createFeedsConsoleServer,
  createFeedsReaderApp,
} from "./server/app.ts";
import { createFeedsMetrics } from "./server/metrics.ts";
import { createFeedsPoller } from "./server/poller.ts";
import { createFeedsPrismaClient } from "./server/postgres/sql.ts";
import { PostgresFeedsStore } from "./server/postgres/store.ts";

const SMOKE_DATABASE_URL = "postgresql://smoke:smoke@127.0.0.1:15432/feeds";

export async function runFeedsSmoke(
  migrationsDir: string,
  clientRoot?: string,
): Promise<void> {
  const migrationCount = await assertMigrationsPresent(migrationsDir);
  const resolvedClientRoot =
    clientRoot ?? path.resolve(import.meta.dir, "../dist/client");
  const store = new PostgresFeedsStore(
    createFeedsPrismaClient(SMOKE_DATABASE_URL),
  );
  const metrics = createFeedsMetrics();
  const poller = createFeedsPoller({
    store,
    shouldRefresh: () => Promise.resolve(false),
  });
  const reader = {
    readerUser: "sjerred",
    readerPassword: "synthetic-smoke-password",
    writeTokenSecret: "synthetic-smoke-write-secret",
  };
  const consoleServer = createFeedsConsoleServer({
    store,
    poller,
    auth: {
      machineToken: "synthetic-smoke-machine",
      operatorLogins: ["smoke@example.com"],
      trustedProxyAddresses: ["127.0.0.1"],
      publicOrigin: "http://127.0.0.1",
    },
    reader,
    port: 0,
    hostname: "127.0.0.1",
    metrics,
    clientRoot: resolvedClientRoot,
  });

  const listener = consoleServer.start({ handleSignals: false });
  const readerApp = createFeedsReaderApp({ store, poller, reader, metrics });
  const readerServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: readerApp.fetch,
  });

  try {
    const consoleOrigin = `http://127.0.0.1:${String(listener.port)}`;
    const readerOrigin = `http://127.0.0.1:${String(readerServer.port)}`;

    const [readerHealth, unauth, readerRoot] = await Promise.all([
      fetch(`${readerOrigin}/healthz`, { signal: AbortSignal.timeout(5000) }),
      fetch(`${consoleOrigin}/`, { signal: AbortSignal.timeout(5000) }),
      fetch(`${readerOrigin}/`, { signal: AbortSignal.timeout(5000) }),
    ]);
    if (!readerHealth.ok) {
      throw new Error(
        `Smoke reader /healthz failed with status ${String(readerHealth.status)}`,
      );
    }
    if (unauth.status !== 403) {
      throw new Error(
        `Expected 403 without Tailscale login, got ${String(unauth.status)}`,
      );
    }
    if (readerRoot.status !== 404) {
      throw new Error(
        `Expected 404 on reader root, got ${String(readerRoot.status)}`,
      );
    }

    await verifyConsoleSpaSmoke({
      origin: consoleOrigin,
      headers: { "tailscale-user-login": "smoke@example.com" },
    });
  } finally {
    await Promise.all([consoleServer.stop(), readerServer.stop()]);
    await store.close();
  }

  process.stdout.write(
    `feeds smoke passed (${String(migrationCount)} migrations)\n`,
  );
}

export function resolveFeedsMigrationsDir(): string {
  return resolveMigrationsDir(
    "FEEDS_MIGRATIONS_DIR",
    path.resolve(import.meta.dir, "../prisma/migrations"),
  );
}

if (import.meta.main) {
  const clientRoot = Bun.env["FEEDS_CLIENT_ROOT"]?.trim();
  await runFeedsSmoke(
    resolveFeedsMigrationsDir(),
    clientRoot !== undefined && clientRoot.length > 0 ? clientRoot : undefined,
  );
}
