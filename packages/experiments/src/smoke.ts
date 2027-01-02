import path from "node:path";
import { verifyConsoleSpaSmoke } from "@shepherdjerred/console-server";
import {
  assertMigrationsPresent,
  resolveMigrationsDir,
} from "@shepherdjerred/prisma-migrator";
import {
  createInternalExperimentServer,
  createPublicExperimentServer,
} from "./app.ts";
import { createPostgresExperimentStore } from "./postgres.ts";

const SMOKE_DATABASE_URL =
  "postgresql://smoke:smoke@127.0.0.1:15432/experiments";

export async function runExperimentsSmoke(
  migrationsDir: string,
  clientRoot?: string,
): Promise<void> {
  const migrationCount = await assertMigrationsPresent(migrationsDir);
  const resolvedClientRoot =
    clientRoot ?? path.resolve(import.meta.dir, "../dist/client");
  const store = createPostgresExperimentStore(SMOKE_DATABASE_URL);
  const internalServer = createInternalExperimentServer({
    store,
    hostname: "127.0.0.1",
    port: 0,
    hubToken: "smoke-hub-token",
    operatorLogins: ["smoke@example.test"],
  });
  const publicServer = createPublicExperimentServer({
    store,
    hostname: "127.0.0.1",
    port: 0,
    machineToken: "smoke-machine-token",
    verifyOperator: () =>
      Promise.resolve({ kind: "human", login: "smoke@example.test" }),
    browserRoot: resolvedClientRoot,
    onShutdown: async () => {
      await internalServer.stop();
      await store.close();
    },
  });

  const internalListener = internalServer.start({ handleSignals: false });
  const publicListener = publicServer.start({ handleSignals: false });
  try {
    const publicOrigin = `http://127.0.0.1:${String(publicListener.port)}`;
    const internalOrigin = `http://127.0.0.1:${String(internalListener.port)}`;

    const internalHealth = await fetch(`${internalOrigin}/healthz`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!internalHealth.ok) {
      throw new Error(
        `Smoke internal /healthz failed with status ${String(internalHealth.status)}`,
      );
    }

    await verifyConsoleSpaSmoke({ origin: publicOrigin });
  } finally {
    await publicServer.stop();
  }

  process.stdout.write(
    `experiments smoke passed (${String(migrationCount)} migrations)\n`,
  );
}

export function resolveExperimentsMigrationsDir(): string {
  return resolveMigrationsDir(
    "EXPERIMENTS_MIGRATIONS_DIR",
    path.resolve(import.meta.dir, "../prisma/migrations"),
  );
}

if (import.meta.main) {
  const clientRoot = Bun.env["EXPERIMENTS_CLIENT_ROOT"]?.trim();
  await runExperimentsSmoke(
    resolveExperimentsMigrationsDir(),
    clientRoot !== undefined && clientRoot.length > 0 ? clientRoot : undefined,
  );
}
