import path from "node:path";
import { Hono } from "hono";
import {
  assertMigrationsPresent,
  resolveMigrationsDir,
} from "@shepherdjerred/prisma-migrator";
import { createDatabase } from "#infrastructure/database.ts";
import { registerServiceRoutes } from "./http/service-routes.ts";
import { mountMediaClient } from "./static/client.ts";

const SMOKE_DATABASE_URL = "postgresql://smoke:smoke@127.0.0.1:15432/media";

export async function runMediaSmoke(
  migrationsDir: string,
  clientRoot?: string,
): Promise<void> {
  const migrationCount = await assertMigrationsPresent(migrationsDir);
  // Exercise Prisma client + pg adapter wiring in the compiled binary.
  const database = createDatabase(SMOKE_DATABASE_URL);
  const resolvedClientRoot =
    clientRoot ?? path.resolve(import.meta.dir, "../../dist");

  const app = new Hono();
  registerServiceRoutes(app, {
    pingDatabase: () => Promise.reject(new Error("smoke has no database")),
  });
  mountMediaClient(app, resolvedClientRoot);

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: app.fetch,
  });

  try {
    const origin = `http://127.0.0.1:${String(server.port)}`;
    const probe = (pathname: string) =>
      fetch(new URL(pathname, origin), { signal: AbortSignal.timeout(5000) });
    const [health, page] = await Promise.all([probe("/health"), probe("/")]);
    const html = await page.text();
    if (!health.ok || !page.ok || !html.includes('<div id="root">')) {
      throw new Error(
        `media smoke failed (health=${String(health.status)}, page=${String(page.status)})`,
      );
    }
    const asset = /src="([^"]+\.js)"/u.exec(html)?.[1];
    if (asset === undefined) {
      throw new Error("media HTML shell missing JS bundle script");
    }
    const assetRes = await probe(asset);
    if (!assetRes.ok) {
      throw new Error(
        `media JS bundle ${asset} returned ${String(assetRes.status)}`,
      );
    }
  } finally {
    await server.stop(true);
    await database.$disconnect();
  }

  process.stdout.write(
    `media smoke passed (${String(migrationCount)} migrations)\n`,
  );
}

export function resolveMediaMigrationsDir(): string {
  return resolveMigrationsDir(
    "MEDIA_MIGRATIONS_DIR",
    path.resolve(import.meta.dir, "../../prisma/migrations"),
  );
}
