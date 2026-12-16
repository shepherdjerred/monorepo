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

const FLAGS_PACKAGE_DIR = path.resolve(import.meta.dir, "..");

/**
 * Provisions an isolated PostgreSQL database on the shared test instance and
 * runs `prisma migrate deploy` for Flags integration tests.
 */
export async function createMigratedTestDatabase(): Promise<{
  readonly databaseUrl: string;
  readonly drop: () => Promise<void>;
}> {
  const adminUrl = ensureSharedPostgres().superUrl;
  const schemaDb = `flags_pg_${crypto.randomUUID().replaceAll("-", "")}`;
  await psqlMaintenanceCommandsAsync(
    [
      `CREATE DATABASE "${schemaDb}"`,
      ownerCommentSql(schemaDb, currentDatabaseOwner()),
    ],
    { adminUrl },
  );

  const drop = async () => {
    await psqlMaintenanceCommandsAsync(
      [`DROP DATABASE IF EXISTS "${schemaDb}" WITH (FORCE)`],
      { adminUrl },
    );
  };

  const databaseUrl = databaseUrlFromAdmin(adminUrl, schemaDb);
  const deploy = await runCommandAsync(
    ["bunx", "--no-install", "prisma", "migrate", "deploy"],
    {
      cwd: FLAGS_PACKAGE_DIR,
      env: envWithPostgresBin({ FLAGS_DATABASE_URL: databaseUrl }),
    },
  );
  if (deploy.exitCode !== 0) {
    await drop();
    throw new Error(
      `Flags migration failed (${String(deploy.exitCode)}): ${deploy.stderr || deploy.stdout}`,
    );
  }
  return { databaseUrl, drop };
}
