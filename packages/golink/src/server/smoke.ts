import path from "node:path";
import { loadMigrationsFromDir } from "@shepherdjerred/prisma-migrator";
import { loadPlatformSites } from "#domain/platform-sites.ts";
import {
  createDatabase,
  createPrismaManualLinkRepository,
} from "#infrastructure/db.ts";
import { createGolinkMetrics } from "#infrastructure/telemetry.ts";
import { createGolinkServer } from "./app.ts";

const SMOKE_DATABASE_URL = "postgresql://smoke:smoke@127.0.0.1:15432/golink";

export async function runGolinkSmoke(
  migrationsDir: string,
  clientRoot?: string,
  platformModelPath?: string,
): Promise<void> {
  const migrations = await loadMigrationsFromDir(migrationsDir);
  if (migrations.length === 0) {
    throw new Error(`No Prisma migrations found in ${migrationsDir}`);
  }

  const platformSites = await loadPlatformSites(platformModelPath);
  const database = createDatabase(SMOKE_DATABASE_URL);
  const repo = createPrismaManualLinkRepository(database);

  const server = createGolinkServer({
    repo,
    getIngressHosts: () => [],
    platformSites,
    dynamicAliasesEnabled: () => Promise.resolve(true),
    writesEnabled: () => Promise.resolve(true),
    metrics: createGolinkMetrics(),
    ...(clientRoot === undefined ? {} : { clientRoot }),
    hostname: "127.0.0.1",
    port: 0,
    onShutdown: async () => {
      await repo.close();
    },
  });

  const listener = server.start({ handleSignals: false });
  try {
    const origin = `http://127.0.0.1:${String(listener.port)}`;
    const health = await fetch(`${origin}/healthz`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!health.ok) {
      throw new Error(
        `Smoke /healthz failed with status ${String(health.status)}`,
      );
    }

    const page = await fetch(`${origin}/`, {
      signal: AbortSignal.timeout(5000),
    });
    const html = await page.text();
    if (!page.ok || !html.includes('<div id="root"></div>')) {
      throw new Error(
        `Smoke / did not serve the SPA shell (status ${String(page.status)})`,
      );
    }

    const assetPath = /src="([^"]+\.js)"/u.exec(html)?.[1];
    if (assetPath === undefined) {
      throw new Error("Smoke / HTML did not reference a built JS asset");
    }
    const asset = await fetch(new URL(assetPath, page.url), {
      signal: AbortSignal.timeout(5000),
    });
    if (!asset.ok) {
      throw new Error(
        `Smoke JS asset ${assetPath} failed with status ${String(asset.status)}`,
      );
    }
  } finally {
    await server.stop();
  }

  process.stdout.write(
    `golink smoke passed (${String(migrations.length)} migrations, ${String(platformSites.length)} platform sites)\n`,
  );
}

export function resolveGolinkMigrationsDir(): string {
  const configured = Bun.env["GOLINK_MIGRATIONS_DIR"]?.trim();
  return configured !== undefined && configured.length > 0
    ? path.resolve(configured)
    : path.resolve(import.meta.dir, "../../prisma/migrations");
}
