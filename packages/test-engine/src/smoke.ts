import path from "node:path";
import { verifyConsoleSpaSmoke } from "@shepherdjerred/console-server";
import {
  assertMigrationsPresent,
  resolveMigrationsDir,
} from "@shepherdjerred/prisma-migrator";
import { createPrismaClient } from "./db.ts";
import { PrismaTestEngineRepository } from "./store/repository-prisma.ts";
import { createTestEngineServer } from "./server.ts";

const SMOKE_DATABASE_URL =
  "postgresql://smoke:smoke@127.0.0.1:15432/test-engine";

export async function runTestEngineSmoke(
  migrationsDir: string,
  clientRoot?: string,
): Promise<void> {
  const migrationCount = await assertMigrationsPresent(migrationsDir);
  const prisma = createPrismaClient(SMOKE_DATABASE_URL);
  const repository = new PrismaTestEngineRepository(prisma);
  const consoleServer = createTestEngineServer({
    clientRoot: clientRoot ?? path.resolve(import.meta.dir, "../dist/client"),
    repository,
    ready: () => Promise.resolve(false),
    ingestToken: "smoke-test-engine-ingest-token",
    maintenanceDatabase: prisma,
    hostname: "127.0.0.1",
    port: 0,
  });

  const listener = consoleServer.start({ handleSignals: false });
  try {
    await verifyConsoleSpaSmoke({
      origin: `http://127.0.0.1:${String(listener.port)}`,
    });
  } finally {
    await consoleServer.stop();
    await prisma.$disconnect();
  }

  process.stdout.write(
    `test-engine smoke passed (${String(migrationCount)} migrations)\n`,
  );
}

export function resolveTestEngineMigrationsDir(): string {
  return resolveMigrationsDir(
    "TEST_ENGINE_MIGRATIONS_DIR",
    path.resolve(import.meta.dir, "../prisma/migrations"),
  );
}
