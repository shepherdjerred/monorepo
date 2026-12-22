import os from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import type { ErrorEvent } from "@sentry/bun";
import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { createPublicApp } from "./app.ts";
import {
  extractSqliteErrorMeta,
  sanitizeStormStatsError,
} from "./error-reporting.ts";
import { configureSqlitePragmas, StormStatsStore } from "./store.ts";
import { createTestSkinTextures } from "./test-harness.ts";

const LogLineSchema = z.object({
  level: z.string(),
  service: z.string(),
  path: z.string(),
  sqliteCode: z.string().optional(),
  sqliteErrno: z.number().optional(),
});

function createRealSqliteError(): Error {
  const db = new Database(":memory:");
  try {
    db.run("SELECT * FROM missing_table_for_test");
  } catch (error) {
    if (error instanceof Error) {
      return error;
    }
  } finally {
    db.close(false);
  }
  throw new Error("Expected SQLiteError to be thrown");
}

describe("storm-stats sqlite pragmas and error reporting", () => {
  test("applies WAL, busy_timeout=10000, synchronous=NORMAL, and foreign_keys=ON via individual PRAGMA calls", async () => {
    const dbPath = path.join(
      os.tmpdir(),
      `storm-stats-pragmas-${crypto.randomUUID()}.sqlite`,
    );
    const store = StormStatsStore.open(dbPath);
    try {
      const inspect = new Database(dbPath);
      try {
        // Verify persistent journal_mode set by StormStatsStore.open before setting connection pragmas.
        const persistedJournal = inspect
          .query<{ journal_mode: string }, []>("PRAGMA journal_mode")
          .get();
        expect(persistedJournal?.journal_mode.toLowerCase()).toBe("wal");

        configureSqlitePragmas(inspect);
        const busyTimeout = inspect
          .query<{ timeout: number }, []>("PRAGMA busy_timeout")
          .get();
        const synchronous = inspect
          .query<{ synchronous: number }, []>("PRAGMA synchronous")
          .get();
        const foreignKeys = inspect
          .query<{ foreign_keys: number }, []>("PRAGMA foreign_keys")
          .get();
        expect(busyTimeout?.timeout).toBe(10_000);
        expect(synchronous?.synchronous).toBe(1);
        expect(foreignKeys?.foreign_keys).toBe(1);
      } finally {
        inspect.close(false);
      }
    } finally {
      store.close();
      await Promise.all(
        [dbPath, `${dbPath}-wal`, `${dbPath}-shm`].map(async (filePath) => {
          const file = Bun.file(filePath);
          if (await file.exists()) {
            await file.delete();
          }
        }),
      );
    }
  });

  test("preserves safe sqliteCode and sqliteErrno tags while redacting sensitive event fields", () => {
    const sqliteError = createRealSqliteError();
    expect(extractSqliteErrorMeta(sqliteError)).toEqual({
      sqliteCode: "SQLITE_ERROR",
      sqliteErrno: 1,
    });

    const event: ErrorEvent = {
      type: undefined,
      user: { username: "Alice" },
      extra: { secret: "player-ip" },
      tags: { player: "Alice", sqliteCode: "unsafe player text" },
      exception: {
        values: [{ type: "SQLiteError", value: "table players leaked" }],
      },
    };
    const sanitized = sanitizeStormStatsError(event, {
      originalException: sqliteError,
    });
    expect(sanitized.tags).toEqual({
      sqliteCode: "SQLITE_ERROR",
      sqliteErrno: "1",
    });
    expect(sanitized.user).toBeUndefined();
    expect(sanitized.extra).toBeUndefined();
    expect(sanitized.exception?.values?.[0]?.value).toBe(
      "Storm stats error (details redacted)",
    );

    const fromTagsOnly: ErrorEvent = {
      type: undefined,
      tags: {
        sqliteCode: "SQLITE_BUSY",
        sqliteErrno: "5",
        secretTag: "drop-me",
      },
      exception: {
        values: [{ type: "SQLiteError", value: "database is locked" }],
      },
    };
    expect(sanitizeStormStatsError(fromTagsOnly).tags).toEqual({
      sqliteCode: "SQLITE_BUSY",
      sqliteErrno: "5",
    });
  });

  test("includes sqliteCode and sqliteErrno in structured error logs", async () => {
    const store = StormStatsStore.open(":memory:");
    const sqliteError = createRealSqliteError();
    const loggedLines: unknown[] = [];
    const logSpy = vi
      .spyOn(console, "error")
      .mockImplementation((line: unknown) => {
        loggedLines.push(line);
      });
    try {
      const app = createPublicApp({
        store,
        skinTextures: createTestSkinTextures(store),
        publicEnabled: () => Promise.reject(sqliteError),
      });
      const response = await app.request("/api/v1/viewer");
      expect(response.status).toBe(500);
      expect(loggedLines).toHaveLength(1);
      const logged = LogLineSchema.parse(JSON.parse(String(loggedLines[0])));
      expect(logged).toEqual({
        level: "error",
        service: "storm-stats",
        path: "/api/v1/viewer",
        sqliteCode: "SQLITE_ERROR",
        sqliteErrno: 1,
      });
    } finally {
      logSpy.mockRestore();
      store.close();
    }
  });
});
