import { createHash, randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";

/**
 * Prisma's PostgreSQL session advisory lock key (`"prsi"` in ASCII / schema-engine
 * `ADVISORY_LOCK_KEY`). Shared with `prisma migrate deploy` so concurrent runs
 * serialize safely.
 */
export const PRISMA_ADVISORY_LOCK_ID = 72_707_369;

export type MigrationEntry = {
  readonly name: string;
  readonly sql: string;
};

export type MigrateOptions =
  | {
      readonly connectionString: string;
      readonly migrations:
        | readonly MigrationEntry[]
        | ReadonlyMap<string, string>;
    }
  | {
      readonly connectionString: string;
      readonly migrationsDir: string;
    };

export type MigrateResult = {
  readonly applied: readonly string[];
  readonly alreadyApplied: readonly string[];
};

type PrismaMigrationRow = {
  readonly id: string;
  readonly checksum: string;
  readonly finished_at: Date | null;
  readonly migration_name: string;
  readonly rolled_back_at: Date | null;
};

const CREATE_PRISMA_MIGRATIONS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
    "id"                  VARCHAR(36) PRIMARY KEY NOT NULL,
    "checksum"            VARCHAR(64) NOT NULL,
    "finished_at"         TIMESTAMPTZ,
    "migration_name"      VARCHAR(255) NOT NULL,
    "logs"                TEXT,
    "rolled_back_at"      TIMESTAMPTZ,
    "started_at"          TIMESTAMPTZ NOT NULL DEFAULT now(),
    "applied_steps_count" INTEGER NOT NULL DEFAULT 0
);
`;

function compareCodeUnits(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/** Computes Prisma's lowercase hex SHA-256 checksum for a `migration.sql` file. */
export function computeMigrationChecksum(sql: string): string {
  return createHash("sha256").update(sql, "utf8").digest("hex");
}

/**
 * Loads `<timestamp>_<name>/migration.sql` entries from a Prisma migrations
 * directory, sorted in Prisma's lexicographical order.
 */
export async function loadMigrationsFromDir(
  migrationsDir: string,
): Promise<MigrationEntry[]> {
  const entries = await readdir(migrationsDir, { withFileTypes: true });
  const directories = entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort(compareCodeUnits);

  const migrations: MigrationEntry[] = [];
  for (const name of directories) {
    const sqlPath = path.join(migrationsDir, name, "migration.sql");
    const file = Bun.file(sqlPath);
    if (!(await file.exists())) {
      throw new Error(
        `Prisma migration directory "${name}" is missing migration.sql at ${sqlPath}`,
      );
    }
    migrations.push({ name, sql: await file.text() });
  }
  return migrations;
}

function ignoreError(): void {
  // Best-effort cleanup when a connection or transaction has already failed.
}

function normalizeMigrations(
  input: readonly MigrationEntry[] | ReadonlyMap<string, string>,
): MigrationEntry[] {
  const list: MigrationEntry[] =
    "get" in input
      ? [...input.entries()].map(([name, sql]) => ({ name, sql }))
      : [...input];

  list.sort((left, right) => compareCodeUnits(left.name, right.name));

  const seen = new Set<string>();
  for (const entry of list) {
    if (entry.name.trim().length === 0) {
      throw new Error("Migration name must not be empty");
    }
    if (seen.has(entry.name)) {
      throw new Error(`Duplicate migration name: ${entry.name}`);
    }
    seen.add(entry.name);
  }
  return list;
}

async function applySingleMigration(
  client: Client,
  migration: MigrationEntry,
): Promise<void> {
  const id = randomUUID();
  const checksum = computeMigrationChecksum(migration.sql);

  await client.query(
    `INSERT INTO "_prisma_migrations" ("id", "checksum", "migration_name", "started_at", "applied_steps_count")
     VALUES ($1, $2, $3, now(), 0)`,
    [id, checksum, migration.name],
  );

  try {
    await client.query("BEGIN");
    await client.query(migration.sql);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(ignoreError);
    const logMessage =
      error instanceof Error ? (error.stack ?? error.message) : String(error);
    await client
      .query(`UPDATE "_prisma_migrations" SET "logs" = $2 WHERE "id" = $1`, [
        id,
        logMessage,
      ])
      .catch(ignoreError);
    throw new Error(
      `Prisma migration "${migration.name}" failed: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  await client.query(
    `UPDATE "_prisma_migrations"
     SET "finished_at" = now(), "applied_steps_count" = 1
     WHERE "id" = $1`,
    [id],
  );
}

/**
 * Applies pending Prisma PostgreSQL migrations under Prisma's advisory lock,
 * maintaining full `_prisma_migrations` compatibility with `prisma migrate`.
 */
export async function runPrismaMigrations(
  options: MigrateOptions,
): Promise<MigrateResult> {
  const migrations =
    "migrationsDir" in options
      ? await loadMigrationsFromDir(options.migrationsDir)
      : normalizeMigrations(options.migrations);

  const client = new Client({ connectionString: options.connectionString });
  await client.connect();

  let lockAcquired = false;
  try {
    await client.query("SELECT pg_advisory_lock($1)", [
      PRISMA_ADVISORY_LOCK_ID,
    ]);
    lockAcquired = true;

    await client.query(CREATE_PRISMA_MIGRATIONS_TABLE_SQL);

    const existing = await client.query<PrismaMigrationRow>(
      `SELECT "id", "checksum", "finished_at", "migration_name", "rolled_back_at"
       FROM "_prisma_migrations"
       ORDER BY "started_at" ASC`,
    );

    const failed = existing.rows.filter(
      (row) => row.finished_at === null && row.rolled_back_at === null,
    );
    if (failed.length > 0) {
      const names = failed.map((row) => row.migration_name).join(", ");
      throw new Error(
        `Found failed Prisma migration(s) that have not been rolled back: ${names}`,
      );
    }

    const appliedNames = new Set(
      existing.rows
        .filter(
          (row) => row.finished_at !== null && row.rolled_back_at === null,
        )
        .map((row) => row.migration_name),
    );

    const applied: string[] = [];
    const alreadyApplied: string[] = [];

    for (const migration of migrations) {
      if (appliedNames.has(migration.name)) {
        alreadyApplied.push(migration.name);
        continue;
      }
      await applySingleMigration(client, migration);
      applied.push(migration.name);
    }

    return { applied, alreadyApplied };
  } finally {
    if (lockAcquired) {
      await client
        .query("SELECT pg_advisory_unlock($1)", [PRISMA_ADVISORY_LOCK_ID])
        .catch(ignoreError);
    }
    await client.end().catch(ignoreError);
  }
}

export async function assertMigrationsPresent(
  migrationsDir: string,
): Promise<number> {
  const migrations = await loadMigrationsFromDir(migrationsDir);
  if (migrations.length === 0) {
    throw new Error(`No Prisma migrations found in ${migrationsDir}`);
  }
  return migrations.length;
}

export function resolveMigrationsDir(
  envVar: string,
  fallbackDir: string,
): string {
  const configured = Bun.env[envVar]?.trim();
  return configured !== undefined && configured.length > 0
    ? path.resolve(configured)
    : path.resolve(fallbackDir);
}

export async function runCliPrismaMigrations(options: {
  readonly serviceName: string;
  readonly migrationsDir: string;
  readonly connectionStringEnvVars?: readonly string[];
}): Promise<MigrateResult> {
  const envVars = options.connectionStringEnvVars ?? ["DATABASE_URL"];
  let connectionString: string | undefined;
  for (const name of envVars) {
    const candidate = Bun.env[name]?.trim();
    if (candidate !== undefined && candidate.length > 0) {
      connectionString = candidate;
      break;
    }
  }
  if (connectionString === undefined) {
    throw new Error(`${envVars.join(" or ")} is required for --migrate`);
  }
  const result = await runPrismaMigrations({
    connectionString,
    migrationsDir: options.migrationsDir,
  });
  console.warn(
    JSON.stringify({
      message: `${options.serviceName}_migrations_completed`,
      applied: result.applied,
      alreadyApplied: result.alreadyApplied,
    }),
  );
  return result;
}
