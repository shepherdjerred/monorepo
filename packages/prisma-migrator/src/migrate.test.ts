import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeMigrationChecksum,
  loadMigrationsFromDir,
  PRISMA_ADVISORY_LOCK_ID,
} from "./migrate.ts";

async function withTempMigrationsDir<T>(
  run: (dir: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "prisma-migrator-unit-"));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("prisma-migrator unit", () => {
  it("uses Prisma's standard PostgreSQL advisory lock key", () => {
    expect(PRISMA_ADVISORY_LOCK_ID).toBe(72_707_369);
  });

  it("computes lowercase 64-char SHA-256 hex checksums", () => {
    const checksum = computeMigrationChecksum("SELECT 1;\n");
    expect(checksum).toMatch(/^[0-9a-f]{64}$/u);
    expect(checksum).toBe(
      "b4e0497804e46e0a0b0b8c31975b062152d551bac49c3c2e80932567b4085dcd",
    );
  });

  it("loads migration directories in lexicographical order and ignores non-directories", async () => {
    await withTempMigrationsDir(async (dir) => {
      await writeFile(
        path.join(dir, "migration_lock.toml"),
        'provider = "postgresql"\n',
      );
      await mkdir(path.join(dir, "20261120000001_second"));
      await writeFile(
        path.join(dir, "20261120000001_second", "migration.sql"),
        "ALTER TABLE t ADD COLUMN b INT;\n",
      );
      await mkdir(path.join(dir, "20261120000000_first"));
      await writeFile(
        path.join(dir, "20261120000000_first", "migration.sql"),
        "CREATE TABLE t (a INT);\n",
      );

      const migrations = await loadMigrationsFromDir(dir);
      expect(migrations).toEqual([
        { name: "20261120000000_first", sql: "CREATE TABLE t (a INT);\n" },
        {
          name: "20261120000001_second",
          sql: "ALTER TABLE t ADD COLUMN b INT;\n",
        },
      ]);
    });
  });

  it("fails loudly when a migration directory is missing migration.sql", async () => {
    await withTempMigrationsDir(async (dir) => {
      await mkdir(path.join(dir, "20261120000000_empty"));

      await expect(loadMigrationsFromDir(dir)).rejects.toThrow(
        /missing migration\.sql/u,
      );
    });
  });
});
