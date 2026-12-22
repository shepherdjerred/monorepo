import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { analyzeMigrationSource } from "./analyze-migration-pagination.ts";
import {
  checkMigrationPagination,
  isMigrationSourcePath,
  runMigrationPaginationCheck,
  selectMigrationFiles,
} from "./check-migration-pagination.ts";

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");

describe("isMigrationSourcePath / selectMigrationFiles", () => {
  test("includes non-test migration TypeScript files and skips tests/generated", () => {
    const selected = selectMigrationFiles([
      "packages/mail/src/migration/sqlite-to-postgres.ts",
      "packages/mail/src/migration/import-sqlite.integration.test.ts",
      "packages/alert-dashboard/src/infrastructure/migration/verify-sqlite-rows.ts",
      "packages/mail/src/migration/generated/client.ts",
      "packages/mail/src/server/store.ts",
      "packages/mail/src/migration/types.d.ts",
    ]);

    expect(selected).toEqual([
      "packages/alert-dashboard/src/infrastructure/migration/verify-sqlite-rows.ts",
      "packages/mail/src/migration/sqlite-to-postgres.ts",
    ]);
    expect(isMigrationSourcePath("scripts/migration/foo.ts")).toBe(false);
  });
});

describe("analyzeMigrationSource — SQLite .all()", () => {
  test("flags direct and prepared unbounded SQLite .all() calls", () => {
    const source = `
      const direct = db.query<Row, []>("SELECT * FROM messages ORDER BY id").all();
      const templated = db.query(\`SELECT * FROM "\${table}" ORDER BY id\`).all();
      const stmt = db.prepare("SELECT id FROM delivery_attempts");
      const prepared = stmt.all();
    `;
    const violations = analyzeMigrationSource(
      "packages/mail/src/migration/bad.ts",
      source,
    );
    expect(violations).toEqual([
      expect.objectContaining({ line: 2, rule: "sqlite-unbounded-all" }),
      expect.objectContaining({ line: 3, rule: "sqlite-unbounded-all" }),
      expect.objectContaining({ line: 5, rule: "sqlite-unbounded-all" }),
    ]);
  });

  test("allows SQLite .all() with LIMIT, Promise.all(), and annotated small tables", () => {
    const source = `
      const page = db.query("SELECT * FROM messages WHERE id > ? ORDER BY id LIMIT ?");
      const rows = page.all(cursor, 50);
      const inline = db.query(\`SELECT * FROM "\${table}" LIMIT ?\`).all(25);
      const SQL = "SELECT * FROM items ORDER BY id limit ?";
      const fromConst = db.query(SQL).all(10);
      const concat = db.query("SELECT * FROM items " + "LIMIT ?").all(10);
      const conditional = db
        .query(flag ? "SELECT * FROM a LIMIT ?" : "SELECT * FROM b LIMIT ?")
        .all(10);
      const parenthesized = (db.query("SELECT * FROM c LIMIT ?") as any).all(5);
      const parallel = await Promise.all([one(), two()]);
      // bounded-small-table: deployment catalog holds <20 environment rows
      const deployments = db.query("SELECT id FROM deployment ORDER BY id").all();
      const directComment = db
        .query("SELECT name FROM store_meta")
        // bounded-small-table: store_meta holds <10 metadata keys
        .all();
    `;
    expect(
      analyzeMigrationSource("packages/mail/src/migration/ok.ts", source),
    ).toEqual([]);
  });

  test("flags ternary SQL when either branch omits LIMIT", () => {
    const source = `
      const rows = db
        .query(flag ? "SELECT * FROM a LIMIT ?" : "SELECT * FROM b")
        .all(10);
    `;
    const violations = analyzeMigrationSource(
      "packages/mail/src/migration/ternary.ts",
      source,
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]?.rule).toBe("sqlite-unbounded-all");
  });

  test("rejects bounded-small-table annotation without a reason", () => {
    const source = `
      // bounded-small-table:
      const rows = db.query("SELECT * FROM messages").all();
    `;
    const violations = analyzeMigrationSource(
      "packages/mail/src/migration/empty-reason.ts",
      source,
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]?.rule).toBe("sqlite-unbounded-all");
  });
});

describe("analyzeMigrationSource — Prisma .findMany()", () => {
  test("flags Prisma .findMany() calls missing take", () => {
    const source = `
      const allRows = await prisma.message.findMany();
      const filtered = await prisma.message.findMany({
        where: { id: { in: ids } },
        orderBy: { id: "asc" },
      });
    `;
    const violations = analyzeMigrationSource(
      "packages/mail/src/migration/bad-prisma.ts",
      source,
    );
    expect(violations).toEqual([
      expect.objectContaining({ line: 2, rule: "prisma-unbounded-find-many" }),
      expect.objectContaining({ line: 3, rule: "prisma-unbounded-find-many" }),
    ]);
  });

  test("allows Prisma .findMany() with take (explicit or shorthand) or bounded annotation", () => {
    const source = `
      const take = 50;
      const explicit = await prisma.message.findMany({
        where: { id: { gt: cursor } },
        orderBy: { id: "asc" },
        take: 100,
      });
      const shorthand = await prisma.message.findMany({ take });
      // bounded-small-table: config table has <20 static entries
      const small = await prisma.storeMeta.findMany({ orderBy: { key: "asc" } });
    `;
    expect(
      analyzeMigrationSource(
        "packages/mail/src/migration/ok-prisma.ts",
        source,
      ),
    ).toEqual([]);
  });
});

describe("checkMigrationPagination", () => {
  test("reports violations in temporary fixture files", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "migration-guard-test-"));
    try {
      const relPath = "packages/demo/src/migration/unbounded.ts";
      const fullPath = path.join(dir, relPath);
      await Bun.write(
        fullPath,
        `export async function run(db: any, prisma: any) {
  const a = db.query("SELECT * FROM big_table").all();
  const b = await prisma.bigTable.findMany({ orderBy: { id: "asc" } });
  return [a, b];
}\n`,
      );
      const violations = await checkMigrationPagination(dir, [relPath]);
      expect(violations).toEqual([
        expect.objectContaining({
          file: relPath,
          line: 2,
          rule: "sqlite-unbounded-all",
        }),
        expect.objectContaining({
          file: relPath,
          line: 3,
          rule: "prisma-unbounded-find-many",
        }),
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("passes cleanly across all tracked migration files in the repository", async () => {
    const violations = await checkMigrationPagination(REPO_ROOT);
    expect(violations).toEqual([]);
  });

  test("CLI runner prints OK on clean files and FAIL on violating fixtures", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "migration-guard-cli-"));
    try {
      const badRel = "packages/demo/src/migration/bad.ts";
      const okRel = "packages/demo/src/migration/ok.ts";
      await Bun.write(
        path.join(dir, badRel),
        `export const x = (db: any) => db.query("SELECT * FROM t").all();\n`,
      );
      await Bun.write(
        path.join(dir, okRel),
        `export const x = (db: any) => db.query("SELECT * FROM t LIMIT ?").all(10);\n`,
      );

      const errLines: string[] = [];
      const failCode = await runMigrationPaginationCheck({
        root: dir,
        explicitFiles: [badRel],
        error: (line) => errLines.push(line),
      });
      expect(failCode).toBe(1);
      expect(
        errLines.some((line) => line.includes("sqlite-unbounded-all")),
      ).toBe(true);

      const okLines: string[] = [];
      const okCode = await runMigrationPaginationCheck({
        root: dir,
        explicitFiles: [okRel],
        log: (line) => okLines.push(line),
      });
      expect(okCode).toBe(0);
      expect(okLines[0]).toContain("check-migration-pagination: OK");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
