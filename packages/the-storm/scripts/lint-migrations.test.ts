import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { lintMigrations } from "./lint-migrations.ts";

const main = "src/main/resources/db/migration";
const towns = `plugin/modules/towns/${main}/towns`;
const core = `plugin/core/${main}/core`;
const create = "CREATE TABLE example(id INTEGER PRIMARY KEY);";

async function run(files: Record<string, string>) {
  await using root = await mkdtempDisposable(
    path.join(tmpdir(), "storm-migrations-"),
  );
  for (const [file, sql] of Object.entries(files)) {
    await Bun.write(path.join(root.path, file), sql, { createPath: true });
  }
  return await lintMigrations(root.path);
}

describe("Storm production migrations", () => {
  it("replays numeric versions in order in isolated databases and ignores test fixtures", async () => {
    await expect(
      run({
        [`${towns}/V10__insert.sql`]:
          "INSERT INTO example(id, name) VALUES (1, 'ready');",
        [`${towns}/V2_1__column.sql`]:
          "ALTER TABLE example ADD COLUMN name TEXT;",
        [`${towns}/V2__table.sql`]: create,
        [`${core}/V1__table.sql`]: create,
        [`${core.replace("/main/", "/test/")}/V1__legacy.sql`]: "invalid",
      }),
    ).resolves.toEqual({ migrations: 4, histories: 2 });
  });

  it("requires production SQL and rejects invalid and equivalent version names", async () => {
    await expect(run({})).rejects.toThrow("No production migrations");
    await expect(run({ [`${core}/schema.sql`]: create })).rejects.toThrow(
      "Invalid Flyway migration name",
    );
    await expect(
      run({
        [`${core}/V2__one.sql`]: create,
        [`${core}/V2.0__two.sql`]: "SELECT 1;",
      }),
    ).rejects.toThrow("Duplicate Flyway version");
  });

  it("reports the broken migration even when only a later statement is invalid", async () => {
    await expect(
      run({
        [`${core}/V1__broken.sql`]: `${create} INSERT INTO example VALUES (;`,
      }),
    ).rejects.toThrow(/V1__broken\.sql: .*syntax error/iu);
  });

  it("enforces foreign keys during each statement even if a later statement would fix them", async () => {
    await expect(
      run({
        [`${towns}/V1__broken.sql`]: `${create}
        CREATE TABLE child(parent INTEGER REFERENCES example(id));
        INSERT INTO child VALUES (1);
        INSERT INTO example VALUES (1);`,
      }),
    ).rejects.toThrow(/V1__broken\.sql: .*foreign key constraint failed/iu);
  });
});
