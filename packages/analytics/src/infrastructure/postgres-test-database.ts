import path from "node:path";
import {
  createEmptyTestDatabase,
  ensureSharedPostgres,
  envWithPostgresBin,
  runCommandAsync,
  type OwnedTestDatabaseHandle,
} from "@shepherdjerred/test-postgres";
import { afterAll, beforeAll } from "vitest";
import {
  createDatabaseHandle,
  createPrismaAnalyticsRepository,
  type PrismaDatabaseHandle,
} from "#infrastructure/prisma/prisma-repository.ts";
import type { AnalyticsRepository } from "#infrastructure/repository.ts";

const packageRoot = path.resolve(import.meta.dir, "../..");

export type MigratedTestDatabase = {
  readonly dbHandle: OwnedTestDatabaseHandle;
  readonly pgHandle: PrismaDatabaseHandle;
  readonly repo: AnalyticsRepository;
};

/** Creates an empty test database, applies every Prisma migration, and opens a repository on it. */
export async function createMigratedTestDatabase(): Promise<MigratedTestDatabase> {
  const shared = ensureSharedPostgres();
  const dbHandle = await createEmptyTestDatabase({
    prefix: "tracker",
    kind: "test",
    adminUrl: shared.superUrl,
  });
  const migrate = await runCommandAsync(["bun", "run", "migrate:deploy"], {
    cwd: packageRoot,
    env: envWithPostgresBin({ DATABASE_URL: dbHandle.url }),
  });
  if (migrate.exitCode !== 0) {
    throw new Error(
      `analytics prisma migrate deploy failed: ${migrate.stderr || migrate.stdout}`,
    );
  }
  const pgHandle = createDatabaseHandle(dbHandle.url);
  return {
    dbHandle,
    pgHandle,
    repo: createPrismaAnalyticsRepository(pgHandle),
  };
}

/** Shares one migrated database across a test file and drops it afterwards. */
export function sharedTestRepository(): () => AnalyticsRepository {
  let database: MigratedTestDatabase | undefined;
  beforeAll(async () => {
    database = await createMigratedTestDatabase();
  });
  afterAll(async () => {
    await database?.repo.close();
    await database?.dbHandle.drop();
  });
  return () => {
    if (database === undefined) throw new Error("Repository not initialized");
    return database.repo;
  };
}
