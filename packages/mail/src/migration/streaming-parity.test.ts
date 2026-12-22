import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  applyBoundedSqlitePragmas,
  createStreamingTableHasher,
  DEFAULT_SQLITE_CACHE_SIZE_KB,
  forEachKeysetBatch,
  forEachUnseenPrismaRows,
} from "./streaming-parity.ts";

describe("applyBoundedSqlitePragmas", () => {
  test("applies bounded cache_size and disables mmap by default", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "streaming-parity-test-"));
    const db = new Database(path.join(dir, "test.sqlite"));
    try {
      applyBoundedSqlitePragmas(db);
      const cacheSize = db
        .query<{ readonly cache_size: number }, []>("PRAGMA cache_size;")
        .get()?.cache_size;
      const mmapSize = db
        .query<{ readonly mmap_size: number }, []>("PRAGMA mmap_size;")
        .get()?.mmap_size;
      const foreignKeys = db
        .query<{ readonly foreign_keys: number }, []>("PRAGMA foreign_keys;")
        .get()?.foreign_keys;

      expect(cacheSize).toBe(-DEFAULT_SQLITE_CACHE_SIZE_KB);
      expect(mmapSize).toBe(0);
      expect(foreignKeys).toBe(0);
    } finally {
      db.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("applies custom limits and optional foreign_keys pragma", () => {
    const db = new Database(":memory:");
    try {
      applyBoundedSqlitePragmas(db, {
        cacheSizeKb: 4096,
        mmapSizeBytes: 0,
        foreignKeys: true,
      });
      const cacheSize = db
        .query<{ readonly cache_size: number }, []>("PRAGMA cache_size;")
        .get()?.cache_size;
      const foreignKeys = db
        .query<{ readonly foreign_keys: number }, []>("PRAGMA foreign_keys;")
        .get()?.foreign_keys;

      expect(cacheSize).toBe(-4096);
      expect(foreignKeys).toBe(1);
    } finally {
      db.close();
    }
  });

  test("rejects invalid pragma sizes", () => {
    const db = new Database(":memory:");
    try {
      expect(() => {
        applyBoundedSqlitePragmas(db, { cacheSizeKb: 0 });
      }).toThrow(RangeError);
      expect(() => {
        applyBoundedSqlitePragmas(db, { cacheSizeKb: -10 });
      }).toThrow(RangeError);
      expect(() => {
        applyBoundedSqlitePragmas(db, { mmapSizeBytes: -1 });
      }).toThrow(RangeError);
    } finally {
      db.close();
    }
  });
});

describe("forEachKeysetBatch", () => {
  test("returns 0 without invoking onBatch on an empty source", async () => {
    let calls = 0;
    const total = await forEachKeysetBatch<{ readonly id: string }, string>({
      batchSize: 10,
      fetchPage: () => [],
      getCursor: (row) => row.id,
      onBatch: () => {
        calls += 1;
      },
    });
    expect(total).toBe(0);
    expect(calls).toBe(0);
  });

  test("streams multiple batches across numeric and string keysets", async () => {
    const db = new Database(":memory:");
    try {
      db.run("CREATE TABLE items (id TEXT PRIMARY KEY, seq INTEGER NOT NULL)");
      const insert = db.query("INSERT INTO items (id, seq) VALUES (?, ?)");
      for (let i = 1; i <= 7; i += 1) {
        insert.run(`item-${String(i).padStart(2, "0")}`, i);
      }

      const firstPage = db.query<{ readonly id: string }, [number]>(
        "SELECT id FROM items ORDER BY id ASC LIMIT ?",
      );
      const nextPage = db.query<{ readonly id: string }, [string, number]>(
        "SELECT id FROM items WHERE id > ? ORDER BY id ASC LIMIT ?",
      );

      const seenBatches: string[][] = [];
      const seenIndices: number[] = [];
      const total = await forEachKeysetBatch({
        batchSize: 3,
        fetchPage: (cursor: string | undefined, limit) =>
          cursor === undefined
            ? firstPage.all(limit)
            : nextPage.all(cursor, limit),
        getCursor: (row) => row.id,
        onBatch: (batch, batchIndex) => {
          seenBatches.push(batch.map((row) => row.id));
          seenIndices.push(batchIndex);
        },
      });

      expect(total).toBe(7);
      expect(seenIndices).toEqual([0, 1, 2]);
      expect(seenBatches).toEqual([
        ["item-01", "item-02", "item-03"],
        ["item-04", "item-05", "item-06"],
        ["item-07"],
      ]);
    } finally {
      db.close();
    }
  });

  test("handles exact batch-size multiples and async fetchers", async () => {
    const items = [1, 2, 3, 4];
    const received: number[][] = [];
    const total = await forEachKeysetBatch({
      batchSize: 2,
      fetchPage: async (cursor: number | undefined, limit) => {
        await Promise.resolve();
        return items
          .filter((value) => cursor === undefined || value > cursor)
          .slice(0, limit);
      },
      getCursor: (value) => value,
      onBatch: async (batch) => {
        await Promise.resolve();
        received.push([...batch]);
      },
    });
    expect(total).toBe(4);
    expect(received).toEqual([
      [1, 2],
      [3, 4],
    ]);
  });

  test("rejects non-positive batchSize and stalls when cursor does not advance", async () => {
    await expect(
      forEachKeysetBatch({
        batchSize: 0,
        fetchPage: () => [],
        getCursor: (x: number) => x,
        onBatch: () => {
          /* unused */
        },
      }),
    ).rejects.toThrow(RangeError);

    await expect(
      forEachKeysetBatch({
        batchSize: 2,
        fetchPage: () => [{ id: "stuck" }],
        getCursor: (row) => row.id,
        onBatch: () => {
          /* unused */
        },
      }),
    ).rejects.toThrow(/did not advance/u);
  });
});

describe("createStreamingTableHasher", () => {
  test("produces deterministic SHA-256 digests for JSON rows", () => {
    const hasher = createStreamingTableHasher();
    hasher.feedJson({ id: 1, name: "alpha" });
    hasher.feedJson({ id: 2, name: "beta" });

    const expected = createHash("sha256")
      .update(`${JSON.stringify({ id: 1, name: "alpha" })}\n`)
      .update(`${JSON.stringify({ id: 2, name: "beta" })}\n`)
      .digest("hex");

    expect(hasher.count()).toBe(2);
    expect(hasher.totalBytes()).toBe(0);
    expect(hasher.digestHex()).toBe(expected);
    // Repeated digest calls are idempotent.
    expect(hasher.digestHex()).toBe(expected);
  });

  test("hashes binary payloads with keys and tracks cumulative bytes", () => {
    const hasher = createStreamingTableHasher();
    const first = new Uint8Array([0x00, 0x01, 0xfe, 0xff]);
    const second = new Uint8Array([0x41, 0x42]);
    hasher.feedBytes("msg-1", first);
    hasher.feedBytes("msg-2", second);

    const expected = createHash("sha256")
      .update("msg-1:")
      .update(first)
      .update("\n")
      .update("msg-2:")
      .update(second)
      .update("\n")
      .digest("hex");

    expect(hasher.count()).toBe(2);
    expect(hasher.totalBytes()).toBe(6);
    expect(hasher.digestHex()).toBe(expected);
  });

  test("throws if fed after digestHex() finalizes the hash", () => {
    const hasher = createStreamingTableHasher();
    hasher.feedJson({ id: 1 });
    hasher.digestHex();
    expect(() => {
      hasher.feedJson({ id: 2 });
    }).toThrow(/after digestHex/u);
    expect(() => {
      hasher.feedBytes("k", new Uint8Array([1]));
    }).toThrow(/after digestHex/u);
  });
});

describe("forEachUnseenPrismaRows", () => {
  test("streams only unseen target IDs in bounded fetch slices", async () => {
    const allTargetIds = [1, 2, 3, 4, 5, 6];
    const seenIds = new Set([1, 3, 5]);
    const fetchedSlices: number[][] = [];
    const extras: number[] = [];

    const count = await forEachUnseenPrismaRows({
      idScanBatchSize: 4,
      rowFetchBatchSize: 1,
      seenIds,
      findIdPage: async ({ where, take }) => {
        await Promise.resolve();
        const gt = where?.id.gt;
        return allTargetIds
          .filter((id) => gt === undefined || id > gt)
          .slice(0, take)
          .map((id) => ({ id }));
      },
      findRowsByIds: async ({ where, take }) => {
        await Promise.resolve();
        const slice = where.id.in.slice(0, take);
        fetchedSlices.push([...slice]);
        return slice.map((id) => ({ id }));
      },
      onRow: (row) => {
        extras.push(row.id);
      },
    });

    expect(count).toBe(3);
    expect(extras).toEqual([2, 4, 6]);
    expect(fetchedSlices).toEqual([[2], [4], [6]]);
  });
});
