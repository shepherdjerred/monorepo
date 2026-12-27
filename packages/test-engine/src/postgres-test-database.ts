import path from "node:path";
import {
  currentDatabaseOwner,
  databaseUrlFromAdmin,
  ensureSharedPostgres,
  envWithPostgresBin,
  ownerCommentSql,
  psqlMaintenanceCommandsAsync,
  runCommandAsync,
} from "@shepherdjerred/test-postgres";
import { afterAll, beforeAll } from "vitest";
import type { PrismaClient } from "#generated/prisma/client.ts";
import { createPrismaClient } from "./db.ts";

export type TestDatabaseHandle = {
  readonly prisma: PrismaClient;
  /** Runs the migrations this database doesn't have yet. */
  readonly migrate: () => Promise<void>;
  readonly teardown: () => Promise<void>;
};

export async function provisionTestDatabase(): Promise<TestDatabaseHandle> {
  const { superUrl } = ensureSharedPostgres();
  const dbName = `test_engine_int_${crypto.randomUUID().replaceAll("-", "")}`;
  const targetUrl = databaseUrlFromAdmin(superUrl, dbName);
  const owner = currentDatabaseOwner();

  await psqlMaintenanceCommandsAsync(
    [`CREATE DATABASE "${dbName}"`, ownerCommentSql(dbName, owner)],
    { adminUrl: superUrl },
  );

  const migrate = async () => {
    const migration = await runCommandAsync(["bun", "run", "migrate:deploy"], {
      cwd: path.resolve(import.meta.dir, ".."),
      env: envWithPostgresBin({ DATABASE_URL: targetUrl }),
    });
    if (migration.exitCode !== 0) {
      throw new Error(
        `Prisma migrate deploy failed: ${migration.stderr || migration.stdout}`,
      );
    }
  };
  await migrate();

  const client = createPrismaClient(targetUrl);
  return {
    prisma: client,
    migrate,
    teardown: async () => {
      await client.$disconnect();
      await psqlMaintenanceCommandsAsync(
        [`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`],
        { adminUrl: superUrl },
      );
    },
  };
}

/** Gives a test file its own migrated database, and removes it afterwards. */
export function useTestDatabase(): () => PrismaClient {
  let handle: TestDatabaseHandle | undefined;
  beforeAll(async () => {
    handle = await provisionTestDatabase();
  });
  afterAll(async () => {
    await handle?.teardown();
  });
  return () => {
    if (handle === undefined) {
      throw new Error("Test database handle was not initialized");
    }
    return handle.prisma;
  };
}
