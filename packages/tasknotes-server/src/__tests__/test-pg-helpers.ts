import { PrismaPg } from "@prisma/adapter-pg";
import {
  currentDatabaseOwner,
  databaseUrlFromAdmin,
  ensureSharedPostgres,
  envWithPostgresBin,
  ownerCommentSql,
  psqlMaintenanceCommandsAsync,
  runCommandAsync,
} from "@shepherdjerred/test-postgres";
import { PrismaClient } from "#generated/prisma/client.ts";

export async function provisionMigratedTestPrisma(
  dbName: string,
  packageRoot: string,
): Promise<{ superUrl: string; prisma: PrismaClient }> {
  const shared = ensureSharedPostgres();
  const databaseUrl = databaseUrlFromAdmin(shared.superUrl, dbName);

  await psqlMaintenanceCommandsAsync(
    [
      `CREATE DATABASE "${dbName}"`,
      ownerCommentSql(dbName, currentDatabaseOwner()),
    ],
    { adminUrl: shared.superUrl },
  );

  const migrate = await runCommandAsync(["bun", "scripts/migrate.ts"], {
    cwd: packageRoot,
    env: envWithPostgresBin({ DATABASE_URL: databaseUrl }),
  });
  if (migrate.exitCode !== 0) {
    throw new Error(
      `tasknotes migrate failed: ${migrate.stderr || migrate.stdout}`,
    );
  }

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: databaseUrl }),
  });
  return { superUrl: shared.superUrl, prisma };
}
