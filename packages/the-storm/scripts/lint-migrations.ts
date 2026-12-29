/** Exercise each production Flyway history against its own empty SQLite database. */
import { Database } from "bun:sqlite";
import path from "node:path";

const migrations = new Bun.Glob(
  "plugin/**/src/main/resources/db/migration/*/*.sql",
);

function migration(file: string) {
  const version = /^V(\d+(?:[._]\d+)*)__.+\.sql$/u.exec(
    path.basename(file),
  )?.[1];
  if (version === undefined)
    throw new Error(`Invalid Flyway migration name: ${file}`);
  return { file, parts: version.split(/[._]/u).map(BigInt) };
}

type Migration = ReturnType<typeof migration>;

function compare(left: Migration, right: Migration): number {
  const length = Math.max(left.parts.length, right.parts.length);
  for (let index = 0; index < length; index++) {
    const difference = (left.parts[index] ?? 0n) - (right.parts[index] ?? 0n);
    if (difference !== 0n) return difference < 0n ? -1 : 1;
  }
  return 0;
}

async function lintHistory(root: string, history: Migration[]): Promise<void> {
  using db = new Database(":memory:");
  db.run("PRAGMA foreign_keys = ON");
  if (
    db.query<{ foreign_keys: number }, []>("PRAGMA foreign_keys").get()
      ?.foreign_keys !== 1
  ) {
    throw new Error("SQLite foreign key enforcement is unavailable");
  }
  const apply = db.transaction((sql: string) => {
    db.run(sql);
    if (db.query("PRAGMA foreign_key_check").get() !== null) {
      throw new Error("Foreign key check failed");
    }
  });
  let previous: Migration | undefined;
  for (const current of history.toSorted(compare)) {
    if (previous !== undefined && compare(previous, current) === 0) {
      throw new Error(
        `Duplicate Flyway version: ${previous.file} and ${current.file}`,
      );
    }
    const sql = await Bun.file(path.join(root, current.file)).text();
    try {
      apply(sql);
    } catch (error) {
      throw new Error(`${current.file}: ${String(error)}`, { cause: error });
    }
    previous = current;
  }
}

export async function lintMigrations(root: string) {
  const files = [
    ...migrations.scanSync({ cwd: root, onlyFiles: true, dot: true }),
  ];
  if (files.length === 0)
    throw new Error(`No production migrations found in ${root}`);
  const histories = Map.groupBy(
    files.map((file) => migration(file)),
    ({ file }) => path.dirname(file),
  );
  for (const history of histories.values()) await lintHistory(root, history);
  return { migrations: files.length, histories: histories.size };
}

if (import.meta.main) {
  const result = await lintMigrations(path.join(import.meta.dir, ".."));
  process.stdout.write(
    `SQLite checked ${String(result.migrations)} migrations across ${String(result.histories)} Flyway histories.\n`,
  );
}
