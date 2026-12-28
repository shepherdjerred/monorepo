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
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  computeMigrationChecksum,
  loadMigrationsFromDir,
  runPrismaMigrations,
} from "./migrate.ts";

const repoRoot = path.resolve(import.meta.dir, "../../..");
const golinkDir = path.join(repoRoot, "packages/golink");
const golinkMigrationsDir = path.join(golinkDir, "prisma/migrations");

let superUrl = "";
const createdDatabases: string[] = [];

async function createTempDatabase(label: string): Promise<string> {
  const suffix = crypto.randomUUID().replaceAll("-", "");
  const dbName = `prisma_migrator_${label}_${suffix}`;
  createdDatabases.push(dbName);
  await psqlMaintenanceCommandsAsync(
    [
      `CREATE DATABASE "${dbName}"`,
      ownerCommentSql(dbName, currentDatabaseOwner()),
    ],
    { adminUrl: superUrl },
  );
  return databaseUrlFromAdmin(superUrl, dbName);
}

beforeAll(() => {
  const shared = ensureSharedPostgres();
  superUrl = shared.superUrl;
});

afterAll(async () => {
  if (superUrl === "") return;
  for (const dbName of createdDatabases) {
    await psqlMaintenanceCommandsAsync(
      [`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`],
      { adminUrl: superUrl },
    );
  }
});

describe("runPrismaMigrations PostgreSQL integration", () => {
  it("applies golink migrations idempotently with exact checksum parity and zero drift in prisma migrate status", async () => {
    const databaseUrl = await createTempDatabase("parity");

    const first = await runPrismaMigrations({
      connectionString: databaseUrl,
      migrationsDir: golinkMigrationsDir,
    });
    expect(first.applied).toEqual(["20261120000000_init"]);
    expect(first.alreadyApplied).toEqual([]);

    // Re-running is idempotent and applies nothing new.
    const second = await runPrismaMigrations({
      connectionString: databaseUrl,
      migrationsDir: golinkMigrationsDir,
    });
    expect(second.applied).toEqual([]);
    expect(second.alreadyApplied).toEqual(["20261120000000_init"]);

    // Verify checksum in _prisma_migrations matches what Prisma expects.
    const [initMigration] = await loadMigrationsFromDir(golinkMigrationsDir);
    if (initMigration === undefined) {
      throw new Error("Expected golink init migration");
    }
    const client = new Client({ connectionString: databaseUrl });
    await client.connect();
    try {
      const rows = await client.query<{
        migration_name: string;
        checksum: string;
        finished_at: Date | null;
        rolled_back_at: Date | null;
        applied_steps_count: number;
      }>(
        `SELECT "migration_name", "checksum", "finished_at", "rolled_back_at", "applied_steps_count"
         FROM "_prisma_migrations"`,
      );
      expect(rows.rows).toHaveLength(1);
      expect(rows.rows[0]?.migration_name).toBe("20261120000000_init");
      expect(rows.rows[0]?.checksum).toBe(
        computeMigrationChecksum(initMigration.sql),
      );
      expect(rows.rows[0]?.finished_at).not.toBeNull();
      expect(rows.rows[0]?.rolled_back_at).toBeNull();
      expect(rows.rows[0]?.applied_steps_count).toBe(1);
    } finally {
      await client.end();
    }

    // Verify Prisma CLI reports zero drift and recognizes the migration state.
    const status = await runCommandAsync(
      ["bunx", "--no-install", "prisma", "migrate", "status"],
      {
        cwd: golinkDir,
        env: envWithPostgresBin({
          DATABASE_URL: databaseUrl,
          CHECKPOINT_DISABLE: "1",
        }),
      },
    );
    expect(status.exitCode).toBe(0);
    expect(status.stdout).toContain("Database schema is up to date!");
  });

  it("fails loudly on un-rolled-back failed migrations and allows re-applying after rollback", async () => {
    const databaseUrl = await createTempDatabase("failed");

    await expect(
      runPrismaMigrations({
        connectionString: databaseUrl,
        migrations: [
          {
            name: "20261120000000_broken",
            sql: "CREATE TABLE ok_table (id INT); INVALID SQL SYNTAX HERE;",
          },
        ],
      }),
    ).rejects.toThrow(/20261120000000_broken/u);

    // Subsequent run must fail loudly because the failed migration is not rolled back.
    await expect(
      runPrismaMigrations({
        connectionString: databaseUrl,
        migrations: [
          {
            name: "20261120000000_broken",
            sql: "CREATE TABLE ok_table (id INT);",
          },
        ],
      }),
    ).rejects.toThrow(/failed Prisma migration.*20261120000000_broken/u);

    // Confirm transaction rolled back ok_table and recorded logs on the failed row.
    const client = new Client({ connectionString: databaseUrl });
    await client.connect();
    try {
      const tableCheck = await client.query<{ exists: boolean }>(
        `SELECT to_regclass('public.ok_table') IS NOT NULL AS "exists"`,
      );
      expect(tableCheck.rows[0]?.exists).toBe(false);

      const failedRow = await client.query<{
        logs: string | null;
        finished_at: Date | null;
      }>(
        `SELECT "logs", "finished_at" FROM "_prisma_migrations" WHERE "migration_name" = '20261120000000_broken'`,
      );
      expect(failedRow.rows[0]?.finished_at).toBeNull();
      expect(failedRow.rows[0]?.logs).toContain("syntax error");

      // Mark rolled back (equivalent to `prisma migrate resolve --rolled-back`).
      await client.query(
        `UPDATE "_prisma_migrations" SET "rolled_back_at" = now() WHERE "migration_name" = '20261120000000_broken'`,
      );
    } finally {
      await client.end();
    }

    // Re-running with fixed SQL now succeeds.
    const fixed = await runPrismaMigrations({
      connectionString: databaseUrl,
      migrations: new Map([
        ["20261120000000_broken", "CREATE TABLE ok_table (id INT);"],
      ]),
    });
    expect(fixed.applied).toEqual(["20261120000000_broken"]);
    expect(fixed.alreadyApplied).toEqual([]);
  });
});
