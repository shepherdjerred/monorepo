import { SQL } from "bun";
import { z } from "zod";

/** Run via the Hub migration init container before serving claims. */
export async function migrateMerge(database: SQL): Promise<void> {
  await database.begin(async (sql) => {
    await sql`SELECT pg_advisory_xact_lock(hashtext('merge:migrate'))`;
    await sql.file(import.meta.dir + "/001-merge.sql");
    await sql.file(import.meta.dir + "/002-merge-train.sql");
    await sql.file(import.meta.dir + "/003-clear-superseded-needs-action.sql");
    await sql.file(
      import.meta.dir + "/004-clear-truncated-ambiguous-needs-action.sql",
    );
    await sql.file(import.meta.dir + "/005-train-landings.sql");
    await sql.file(import.meta.dir + "/006-admission-priority.sql");
    await sql.file(import.meta.dir + "/007-train-event-evidence.sql");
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
