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

const MAIL_PACKAGE_DIR = path.resolve(import.meta.dir, "../../..");

async function deployMailSchema(databaseUrl: string): Promise<void> {
  const result = await runCommandAsync(["bun", "run", "migrate:deploy"], {
    cwd: MAIL_PACKAGE_DIR,
    env: envWithPostgresBin({ DATABASE_URL: databaseUrl }),
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `Mail Prisma migration failed (exit ${String(result.exitCode)}): ${result.stderr || result.stdout}`,
    );
  }
}

/**
 * Allocates an isolated database on the shared test PostgreSQL instance with
 * Mail's Prisma migrations applied for extended-tier integration tests.
 */
export async function createMigratedMailTestDatabase(): Promise<{
  readonly databaseUrl: string;
  readonly drop: () => Promise<void>;
}> {
  const shared = ensureSharedPostgres();
  const dbName = `mail_test_${crypto.randomUUID().replaceAll("-", "")}`;
  const databaseUrl = databaseUrlFromAdmin(shared.superUrl, dbName);
  const drop = async (): Promise<void> => {
    await psqlMaintenanceCommandsAsync(
      [`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`],
      { adminUrl: shared.superUrl },
    );
  };

  await psqlMaintenanceCommandsAsync(
    [
      `CREATE DATABASE "${dbName}"`,
      ownerCommentSql(dbName, currentDatabaseOwner()),
    ],
    { adminUrl: shared.superUrl },
  );

  try {
    await deployMailSchema(databaseUrl);
  } catch (error) {
    await drop();
    throw error;
  }

  return { databaseUrl, drop };
}
