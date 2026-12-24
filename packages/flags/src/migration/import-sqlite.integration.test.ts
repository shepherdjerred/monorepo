import { Database } from "bun:sqlite";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import { createFlagsPrismaClient } from "@shepherdjerred/flags/readiness/postgres-pool.ts";
import { PostgresFlagsStore } from "@shepherdjerred/flags/postgres-store.ts";
import { createMigratedTestDatabase } from "@shepherdjerred/flags/postgres-test-database.ts";
import { asyncFlagsRepository } from "@shepherdjerred/flags/repository.ts";
import { FlagStore } from "@shepherdjerred/flags/store.ts";
import { importSqliteIntoPostgres } from "./import-sqlite.ts";
import {
  copySqliteToPostgres,
  openSqliteSnapshot,
  STORAGE_CUTOVER_KEY,
} from "./sqlite-to-postgres.ts";
import { verifySqliteImport } from "./verify-sqlite-import.ts";

const seedActor = { kind: "system", id: "seed" } as const;
const operator = { kind: "human", id: "shepherdjerred@gmail.com" } as const;
const machine = { kind: "machine", id: "check-flag-inventory" } as const;

const extraBoolean: FlagValue = {
  type: "boolean",
  key: "delivery-writes-enabled",
  default: true,
  rollouts: [
    {
      constraints: [{ property: "service", value: "delivery" }],
      result: false,
    },
  ],
};

function populateRealisticSqlite(dbPath: string): void {
  let tick = Date.parse("2026-11-26T12:00:00.000Z");
  const store = FlagStore.open(dbPath, {
    now: () => {
      tick += 1000;
      return new Date(tick);
    },
  });
  try {
    store.seedFromInventory(seedActor);
    const dares = store.flag("scout/prod", "dares_enabled");
    if (dares?.flag.type !== "boolean") {
      throw new Error("dares_enabled missing");
    }
    const updated = store.apply(
      "scout/prod",
      dares.revision,
      [{ ...dares.flag, default: true }, extraBoolean],
      operator,
    );
    if (!updated.ok) throw new Error("apply failed");
    const retired = store.retire(
      "scout/prod",
      updated.revision,
      [extraBoolean.key],
      machine,
    );
    if (!retired.ok) throw new Error("retire failed");
  } finally {
    store.close();
  }
}

describe("Flags SQLite -> PostgreSQL cutover importer", () => {
  test("rehearses, cuts over from a read-only WAL directory, preserves sequence high-water, and stays idempotent", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "flags-import-ro-"));
    const dbPath = path.join(dir, "flags.sqlite");
    const database = await createMigratedTestDatabase();
    try {
      populateRealisticSqlite(dbPath);

      // Simulate an uncheckpointed WAL write left on a read-only PVC mount.
      const walWriter = new Database(dbPath);
      try {
        walWriter.run("PRAGMA wal_autocheckpoint = 0");
        walWriter
          .query(
            "INSERT INTO store_meta (name, value) VALUES ('rehearsal_wal_note', 'from-wal')",
          )
          .run();
      } finally {
        walWriter.close();
      }

      // Lock down file and directory permissions like a Kubernetes readOnly: true mount.
      await chmod(dbPath, 0o444);
      await chmod(dir, 0o555);

      const rehearsal = await importSqliteIntoPostgres({
        from: dbPath,
        databaseUrl: database.databaseUrl,
        cutover: false,
      });
      expect(rehearsal.status).toBe("verified");
      if (rehearsal.status !== "verified") throw new Error("expected verified");
      expect(rehearsal.report.ok).toBe(true);
      expect(rehearsal.report.readPaths.mismatches).toEqual([]);
      expect(rehearsal.report.readPaths.checks).toBeGreaterThan(50);
      for (const table of rehearsal.report.tables) {
        expect(table.rowsEqual).toBe(true);
        expect(table.sqlite).toBe(table.postgres);
        expect(table.sqlite).toBeGreaterThan(0);
      }

      // Cutover writes the marker after full parity passes.
      const cutover = await importSqliteIntoPostgres({
        from: dbPath,
        databaseUrl: database.databaseUrl,
        cutover: true,
        now: () => new Date("2026-12-16T22:00:00.000Z"),
      });
      expect(cutover.status).toBe("cut-over");

      // A new write in PostgreSQL advances revision and audit id strictly above SQLite's max.
      const pgStore = await PostgresFlagsStore.open(database.databaseUrl);
      const checkClient = createFlagsPrismaClient(database.databaseUrl);
      try {
        const beforeMeta = await checkClient.storeMeta.findUnique({
          where: { name: "rehearsal_wal_note" },
        });
        expect(beforeMeta?.value).toBe("from-wal");

        const current = await pgStore.flag("scout/prod", "dares_enabled");
        if (current?.flag.type !== "boolean") {
          throw new Error("dares_enabled missing after cutover");
        }
        const beforeMaxAudit = await pgStore.audit.lastChange(
          "scout/prod",
          "dares_enabled",
        );
        const postWrite = await pgStore.apply(
          "scout/prod",
          current.revision,
          [{ ...current.flag, default: false }],
          operator,
        );
        expect(postWrite).toEqual({ ok: true, revision: current.revision + 1 });
        const afterMaxAudit = await pgStore.audit.lastChange(
          "scout/prod",
          "dares_enabled",
        );
        expect(afterMaxAudit?.id).toBeGreaterThan(beforeMaxAudit?.id ?? 0);

        // Second --cutover exits already-cut-over without overwriting the post-cutover write.
        const secondCutover = await importSqliteIntoPostgres({
          from: dbPath,
          databaseUrl: database.databaseUrl,
          cutover: true,
        });
        expect(secondCutover.status).toBe("already-cut-over");
        expect(
          await pgStore.evaluate("scout/prod", "dares_enabled", {}),
        ).toEqual({ kind: "value", value: false });

        // Post-cutover rehearsal is refused so PostgreSQL cannot be overwritten.
        const refused = await importSqliteIntoPostgres({
          from: dbPath,
          databaseUrl: database.databaseUrl,
          cutover: false,
        });
        expect(refused.status).toBe("refused");
      } finally {
        await checkClient.$disconnect();
        await pgStore.close();
      }
    } finally {
      await chmod(dir, 0o755);
      await chmod(dbPath, 0o644);
      await rm(dir, { recursive: true, force: true });
      await database.drop();
    }
  });

  test("detects tampered PostgreSQL data and refuses to mark cutover", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "flags-import-tamper-"));
    const dbPath = path.join(dir, "flags.sqlite");
    const database = await createMigratedTestDatabase();
    const prisma = createFlagsPrismaClient(database.databaseUrl);
    try {
      populateRealisticSqlite(dbPath);
      const snapshot = await openSqliteSnapshot(dbPath);
      try {
        await copySqliteToPostgres(snapshot, prisma);
        // Tamper with one flag in PostgreSQL after copy.
        await prisma.deployment.update({
          where: { id: "scout/prod" },
          data: { revision: 999 },
        });
        const postgres = await PostgresFlagsStore.fromClient(prisma, {
          ownsClient: false,
        });
        const report = await verifySqliteImport({
          snapshot,
          sqlite: asyncFlagsRepository(snapshot.store),
          postgres,
          prisma,
        });
        expect(report.ok).toBe(false);
        const deploymentTable = report.tables.find(
          (entry) => entry.table === "deployment",
        );
        expect(deploymentTable?.rowsEqual).toBe(false);
        expect(deploymentTable?.differingKeys).toContain("scout/prod");
        expect(report.readPaths.mismatches).toContain("revision:scout/prod");
        const marker = await prisma.storeMeta.findUnique({
          where: { name: STORAGE_CUTOVER_KEY },
        });
        expect(marker).toBeNull();
      } finally {
        await snapshot.release();
      }
    } finally {
      await prisma.$disconnect();
      await rm(dir, { recursive: true, force: true });
      await database.drop();
    }
  });
});
