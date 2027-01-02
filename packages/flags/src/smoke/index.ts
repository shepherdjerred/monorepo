import path from "node:path";
import { verifyConsoleSpaSmoke } from "@shepherdjerred/console-server";
import {
  loadMigrationsFromDir,
  resolveMigrationsDir,
} from "@shepherdjerred/prisma-migrator";
import {
  createFlagsEvaluationApp,
  createFlagsServer,
} from "@shepherdjerred/flags/app.ts";
import { createFlagsMetrics } from "@shepherdjerred/flags/metrics.ts";
import { asyncFlagsRepository } from "@shepherdjerred/flags/repository.ts";
import { FlagStore } from "@shepherdjerred/flags/store.ts";
import { createFlagsUsageTracker } from "@shepherdjerred/flags/usage.ts";

export async function runFlagsSmoke(
  migrationsDir: string,
  clientRoot?: string,
): Promise<void> {
  const migrations = await loadMigrationsFromDir(migrationsDir);
  if (migrations.length === 0) {
    throw new Error(`No Prisma migrations found in ${migrationsDir}`);
  }

  const resolvedClientRoot =
    clientRoot ?? path.resolve(import.meta.dir, "../../dist/client");
  const store = asyncFlagsRepository(FlagStore.open(":memory:"));
  await store.seedFromInventory({ kind: "system", id: "seed" });
  const metrics = createFlagsMetrics(store);
  const usage = createFlagsUsageTracker();

  let evaluationServer: ReturnType<typeof Bun.serve> | undefined;
  const management = createFlagsServer({
    store,
    auth: {
      machineToken: undefined,
      operatorLogins: ["smoke@example.test"],
      trustedProxyAddresses: ["127.0.0.1"],
      publicOrigin: "http://127.0.0.1",
    },
    metrics,
    usage,
    port: 0,
    hostname: "127.0.0.1",
    clientRoot: resolvedClientRoot,
    onShutdown: async () => {
      await evaluationServer?.stop();
      await store.close();
    },
  });

  const listener = management.start({ handleSignals: false });
  try {
    const evalApp = createFlagsEvaluationApp({ store, metrics, usage });
    evaluationServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: evalApp.fetch,
    });

    const origin = `http://127.0.0.1:${String(listener.port)}`;
    const evalOrigin = `http://127.0.0.1:${String(evaluationServer.port)}`;

    const evalReady = await fetch(`${evalOrigin}/readyz`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!evalReady.ok) {
      throw new Error(
        `Smoke evaluation /readyz failed with status ${String(evalReady.status)}`,
      );
    }

    await verifyConsoleSpaSmoke({
      origin,
      headers: { "tailscale-user-login": "smoke@example.test" },
    });
  } finally {
    await management.stop();
  }

  process.stdout.write(
    `flags smoke passed (${String(migrations.length)} migrations)\n`,
  );
}

export function resolveFlagsMigrationsDir(): string {
  return resolveMigrationsDir(
    "FLAGS_MIGRATIONS_DIR",
    path.resolve(import.meta.dir, "../../prisma/migrations"),
  );
}
