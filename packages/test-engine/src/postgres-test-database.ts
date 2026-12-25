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
import type { PrismaClient } from "#generated/prisma/client.ts";
import { createPrismaClient } from "./db.ts";

export type TestDatabaseHandle = {
  readonly prisma: PrismaClient;
  readonly teardown: () => Promise<void>;
};

/** A migrated, empty database of its own for one integration test file. */
export async function provisionTestDatabase(): Promise<TestDatabaseHandle> {
  const { superUrl } = ensureSharedPostgres();
  const dbName = `test_engine_int_${crypto.randomUUID().replaceAll("-", "")}`;
  const targetUrl = databaseUrlFromAdmin(superUrl, dbName);
  const owner = currentDatabaseOwner();

  await psqlMaintenanceCommandsAsync(
    [`CREATE DATABASE "${dbName}"`, ownerCommentSql(dbName, owner)],
    { adminUrl: superUrl },
  );

  const migration = await runCommandAsync(["bun", "run", "migrate:deploy"], {
    cwd: path.resolve(import.meta.dir, ".."),
    env: envWithPostgresBin({ DATABASE_URL: targetUrl }),
  });
  if (migration.exitCode !== 0) {
    throw new Error(
      `Prisma migrate deploy failed: ${migration.stderr || migration.stdout}`,
    );
  }

  const client = createPrismaClient(targetUrl);
  return {
    prisma: client,
    teardown: async () => {
      await client.$disconnect();
      await psqlMaintenanceCommandsAsync(
        [`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`],
        { adminUrl: superUrl },
      );
    },
  };
}
