import path from "node:path";
import { verifyConsoleSpaSmoke } from "@shepherdjerred/console-server";
import {
  assertMigrationsPresent,
  resolveMigrationsDir,
} from "@shepherdjerred/prisma-migrator";
import { createDatabase } from "#infrastructure/database.ts";
import { Delivery } from "#infrastructure/delivery.ts";
import { createTrustedProxyAddresses } from "#infrastructure/ingress/proxy.ts";
import { createApp } from "#server/app.ts";

const SMOKE_DATABASE_URL = "postgresql://smoke:smoke@127.0.0.1:15432/delivery";

export async function runDeliverySmoke(
  migrationsDir: string,
  clientRoot?: string,
): Promise<void> {
  const migrationCount = await assertMigrationsPresent(migrationsDir);
  const database = createDatabase(SMOKE_DATABASE_URL);
  const delivery = new Delivery(database, 1);

  const app = createApp({
    ...(clientRoot === undefined ? {} : { clientRoot }),
    delivery,
    ciOrigin: "https://woodpecker.sjer.red",
    ciRepositoryId: 1,
    qualifyBuild: () => Promise.reject(new Error("disabled in smoke")),
    config: {
      publicOrigin: "http://127.0.0.1",
      machineCredentials: [],
      writesEnabled: () => Promise.resolve(false),
      operatorLogins: () => Promise.resolve([]),
      trustedProxyAddresses: createTrustedProxyAddresses(),
    },
    peerAddress: (request) => server.requestIP(request)?.address ?? null,
  });

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: app.fetch,
  });
  try {
    await verifyConsoleSpaSmoke({
      origin: `http://127.0.0.1:${String(server.port)}`,
    });
  } finally {
    await server.stop();
    await database.$disconnect();
  }

  process.stdout.write(
    `delivery smoke passed (${String(migrationCount)} migrations)\n`,
  );
}

export function resolveDeliveryMigrationsDir(): string {
  return resolveMigrationsDir(
    "DELIVERY_MIGRATIONS_DIR",
    path.resolve(import.meta.dir, "../../../prisma/migrations"),
  );
}
