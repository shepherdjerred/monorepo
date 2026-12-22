import { describe, expect, it } from "vitest";
import { behaviorConfig } from "#infrastructure/config.ts";
import { createDatabase, type Database } from "#infrastructure/database.ts";
import { createMetrics } from "#infrastructure/metrics.ts";
import type { ObjectStore } from "#infrastructure/object-store.ts";
import { memoryObjectStore } from "#testing/memory-object-store.ts";
import { createMaintenance } from "./maintenance.ts";
import { createTokenCache } from "./token-cache.ts";

const HOUR_MS = 3_600_000;
const NOW = new Date("2026-12-22T12:00:00.000Z");

function emptyDatabase(): Database {
  const base = createDatabase("postgres://unused:unused@127.0.0.1:1/unused");
  const overrides: Record<string, unknown> = {
    actor: {
      upsert: () => Promise.resolve({ id: "actor-maintenance" }),
    },
    uploadSession: {
      findMany: () => Promise.resolve([]),
      deleteMany: () => Promise.resolve({ count: 0 }),
    },
    board: {
      findMany: () => Promise.resolve([]),
    },
    blob: {
      findMany: () => Promise.resolve([]),
    },
    event: {
      create: () => Promise.resolve({ seq: 1 }),
    },
    $queryRaw: () => Promise.resolve([]),
    $executeRaw: () => Promise.resolve(0),
  };
  return new Proxy(base, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && prop in overrides) {
        return overrides[prop];
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

function setup(
  options: {
    store?: ObjectStore;
    flagValues?: Record<string, unknown>;
    now?: Date;
  } = {},
) {
  const store = options.store ?? memoryObjectStore();
  const now = options.now ?? NOW;
  const maintenance = createMaintenance({
    db: emptyDatabase(),
    store,
    settings: behaviorConfig("test", {
      flagValues: {
        "artifacts-blob-grace-hours": 24,
        ...options.flagValues,
      },
    }),
    origins: {
      app: "https://artifacts.example.test",
      content: "https://artifacts-content.example.test",
    },
    metrics: createMetrics(),
    tokens: createTokenCache(() => now.getTime()),
    now: () => now,
  });
  return { maintenance, store };
}

describe("maintenance multipart upload cleanup", () => {
  it("aborts stale multipart uploads older than blobGraceHours and keeps fresh ones", async () => {
    const store = memoryObjectStore();
    store.addMultipartUpload(
      "objects/stale-1",
      "up-stale-1",
      new Date(NOW.getTime() - 25 * HOUR_MS),
    );
    store.addMultipartUpload(
      "objects/stale-2",
      "up-stale-2",
      new Date(NOW.getTime() - 48 * HOUR_MS),
    );
    store.addMultipartUpload(
      "objects/fresh-boundary",
      "up-fresh-boundary",
      new Date(NOW.getTime() - 24 * HOUR_MS),
    );
    store.addMultipartUpload(
      "objects/fresh-recent",
      "up-fresh-recent",
      new Date(NOW.getTime() - 1 * HOUR_MS),
    );
    store.addMultipartUpload(
      "other-prefix/stale",
      "up-other",
      new Date(NOW.getTime() - 72 * HOUR_MS),
    );

    const { maintenance } = setup({ store });
    const result = await maintenance.cleanup();

    expect(result).toEqual({
      status: "ok",
      expiredSessions: 0,
      purgedBoards: 0,
      deletedBlobs: 0,
      deletedOrphans: 0,
      abortedMultipartUploads: 2,
      prunedEvents: 0,
      more: false,
    });
    expect(store.multipartUploads().map((upload) => upload.uploadId)).toEqual([
      "up-fresh-boundary",
      "up-fresh-recent",
      "up-other",
    ]);
  });

  it("returns abortedMultipartUploads: 0 and changes nothing when paused", async () => {
    const store = memoryObjectStore();
    store.addMultipartUpload(
      "objects/stale-1",
      "up-stale-1",
      new Date(NOW.getTime() - 48 * HOUR_MS),
    );

    const { maintenance } = setup({
      store,
      flagValues: { "artifacts-enabled": false },
    });
    const result = await maintenance.cleanup();

    expect(result).toEqual({
      status: "paused",
      expiredSessions: 0,
      purgedBoards: 0,
      deletedBlobs: 0,
      deletedOrphans: 0,
      abortedMultipartUploads: 0,
      prunedEvents: 0,
      more: false,
    });
    expect(store.multipartUploads()).toHaveLength(1);
  });

  it("pages through large sets of incomplete multipart uploads across runs", async () => {
    const store = memoryObjectStore();
    const staleDate = new Date(NOW.getTime() - 36 * HOUR_MS);
    for (let index = 0; index < 620; index += 1) {
      store.addMultipartUpload(
        `objects/bulk-${String(index).padStart(4, "0")}`,
        `up-${String(index).padStart(4, "0")}`,
        staleDate,
      );
    }

    const { maintenance } = setup({ store });
    const first = await maintenance.cleanup();
    expect(first.abortedMultipartUploads).toBe(500);
    expect(first.more).toBe(true);

    const second = await maintenance.cleanup();
    expect(second.abortedMultipartUploads).toBe(120);
    expect(second.more).toBe(false);
    expect(store.multipartUploads()).toEqual([]);
  });

  it("continues aborting remaining uploads when one abort fails", async () => {
    const store = memoryObjectStore();
    const staleDate = new Date(NOW.getTime() - 36 * HOUR_MS);
    store.addMultipartUpload("objects/a-fail", "up-fail", staleDate);
    store.addMultipartUpload("objects/b-ok", "up-ok", staleDate);

    const wrapped: ObjectStore = {
      ...store,
      abortMultipartUpload: async (key, uploadId) => {
        if (uploadId === "up-fail") throw new Error("transient s3 failure");
        await store.abortMultipartUpload(key, uploadId);
      },
    };

    const { maintenance } = setup({ store: wrapped });
    const result = await maintenance.cleanup();

    expect(result.abortedMultipartUploads).toBe(1);
    expect(store.multipartUploads().map((upload) => upload.uploadId)).toEqual([
      "up-fail",
    ]);
  });
});
