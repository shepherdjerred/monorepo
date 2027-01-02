import path from "node:path";
import { verifyConsoleSpaSmoke } from "@shepherdjerred/console-server";
import {
  loadMigrationsFromDir,
  resolveMigrationsDir,
} from "@shepherdjerred/prisma-migrator";
import { createChangeHub } from "#infrastructure/change-hub.ts";
import {
  ARTIFACTS_SMOKE_ENV,
  BootstrapSchema,
} from "#infrastructure/bootstrap.ts";
import { behaviorConfig } from "#infrastructure/config.ts";
import { createDatabase } from "#infrastructure/database.ts";
import { createObjectStore } from "#infrastructure/object-store.ts";
import { createViewerAssets } from "#server/assets.ts";
import { startServer } from "#server/server.ts";

export async function runArtifactsSmoke(
  migrationsDir: string,
  options: {
    readonly clientRoot?: string | undefined;
    readonly bridgePath?: string | undefined;
    readonly viewerDir?: string | undefined;
  } = {},
): Promise<void> {
  const migrations = await loadMigrationsFromDir(migrationsDir);
  if (migrations.length === 0) {
    throw new Error(`No Prisma migrations found in ${migrationsDir}`);
  }

  const env = {
    ...ARTIFACTS_SMOKE_ENV,
    ...(options.clientRoot === undefined
      ? {}
      : { ARTIFACTS_CLIENT_ROOT: options.clientRoot }),
    ...(options.bridgePath === undefined
      ? {}
      : { ARTIFACTS_BRIDGE_PATH: options.bridgePath }),
    ...(options.viewerDir === undefined
      ? {}
      : { ARTIFACTS_VIEWER_DIR: options.viewerDir }),
  };

  const config = BootstrapSchema.parse(env);
  const settings = behaviorConfig(config.ENVIRONMENT, {
    flagsDisabled: true,
    environment: env,
  });
  const db = createDatabase(config.DATABASE_URL);
  const hub = createChangeHub(config.DATABASE_URL);
  const { server, listening } = await startServer({
    config,
    db,
    store: createObjectStore(config),
    settings,
    hub,
  });

  try {
    const origin = `http://127.0.0.1:${String(listening.port)}`;
    const appHost = new URL(config.ARTIFACTS_APP_ORIGIN).host;
    const contentHost = new URL(config.ARTIFACTS_CONTENT_ORIGIN).host;

    await verifyConsoleSpaSmoke({
      origin,
      headers: {
        host: appHost,
        "tailscale-user-login": "smoke@example.test",
      },
    });

    const bridge = await fetch(`${origin}/_bridge/v1.js`, {
      headers: {
        host: contentHost,
        "tailscale-user-login": "smoke@example.test",
      },
      signal: AbortSignal.timeout(5000),
    });
    if (!bridge.ok) {
      throw new Error(
        `Smoke /_bridge/v1.js failed with status ${String(bridge.status)}`,
      );
    }

    const viewer = createViewerAssets(config.ARTIFACTS_VIEWER_DIR);
    const mermaidEntry = await viewer.mermaidEntry();
    if (!mermaidEntry.startsWith("/_viewer/mermaid-viewer-")) {
      throw new Error(`Unexpected mermaid viewer entry: ${mermaidEntry}`);
    }
  } finally {
    await server.stop();
    await db.$disconnect();
  }

  process.stdout.write(
    `artifacts smoke passed (${String(migrations.length)} migrations)\n`,
  );
}

export function resolveArtifactsMigrationsDir(): string {
  return resolveMigrationsDir(
    "ARTIFACTS_MIGRATIONS_DIR",
    path.resolve(import.meta.dir, "../prisma/migrations"),
  );
}
