import path from "node:path";
import { SQL } from "bun";
import { z } from "zod";

export const MERGE_MIGRATION_FILES = [
  "001-merge.sql",
  "002-merge-train.sql",
  "003-clear-superseded-needs-action.sql",
  "004-clear-truncated-ambiguous-needs-action.sql",
  "005-train-landings.sql",
  "006-admission-priority.sql",
  "007-train-event-evidence.sql",
] as const;

export function resolveMergeMigrationsDir(override?: string): string {
  const configured = override ?? Bun.env["MERGE_MIGRATIONS_DIR"]?.trim();
  return configured !== undefined && configured.length > 0
    ? path.resolve(configured)
    : import.meta.dir;
}

export async function assertMergeMigrationsPresent(
  migrationsDir?: string,
): Promise<number> {
  const dir = resolveMergeMigrationsDir(migrationsDir);
  for (const filename of MERGE_MIGRATION_FILES) {
    const filePath = path.join(dir, filename);
    if (!(await Bun.file(filePath).exists())) {
      throw new Error(`Missing merge migration file: ${filePath}`);
    }
  }
  return MERGE_MIGRATION_FILES.length;
}

/** Run via the Hub migration init container before serving claims. */
export async function migrateMerge(
  database: SQL,
  migrationsDir?: string,
): Promise<void> {
  const dir = resolveMergeMigrationsDir(migrationsDir);
  await database.begin(async (sql) => {
    await sql`SELECT pg_advisory_xact_lock(hashtext('merge:migrate'))`;
    for (const filename of MERGE_MIGRATION_FILES) {
      await sql.file(path.join(dir, filename));
    }
  });
}

if (import.meta.main) {
  const database = new SQL(
    z
      .string()
      .regex(/^postgres(?:ql)?:\/\//u)
      .parse(Bun.env["MERGE_DATABASE_URL"]),
  );
  try {
    await migrateMerge(database);
  } finally {
    await database.close();
  }
}
