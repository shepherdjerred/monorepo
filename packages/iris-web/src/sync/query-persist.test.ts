import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import {
  attachQueryPersistence,
  classifyPersistableQueryKey,
  hydrateQueryCacheFromIdb,
  type IdbFactoryLike,
} from "#src/sync/query-persist.ts";

function listKey() {
  return [["sessions", "list"], { type: "query" }] as const;
}

function sessionKey(sessionId: string) {
  return [
    ["sessions", "get"],
    { input: { sessionId }, type: "query" },
  ] as const;
}

function createFakeRequest<T>(compute: () => T): EventTarget & { result: T } {
  const req = Object.assign(new EventTarget(), {
    result: compute(),
  });
  queueMicrotask(() => {
    req.result = compute();
    req.dispatchEvent(new Event("success"));
  });
  return req;
}

function createFakeIndexedDb(
  initialEntries: readonly [string, unknown][] = [],
  opts: { readonly failWrites?: boolean; readonly failOpen?: boolean } = {},
) {
  const storeData = new Map<string, unknown>(initialEntries);

  const fakeDb = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => ({}),
    transaction: (_name: string, mode?: IDBTransactionMode) => {
      const txTarget = new EventTarget();
      const pendingOps: (() => void)[] = [];
      let scheduled = false;
      const flush = () => {
        if (scheduled) return;
        scheduled = true;
        queueMicrotask(() => {
          if (mode === "readwrite" && opts.failWrites === true) {
            queueMicrotask(() => {
              txTarget.dispatchEvent(new Event("abort"));
            });
            return;
          }
          for (const op of pendingOps) op();
          queueMicrotask(() => {
            txTarget.dispatchEvent(new Event("complete"));
          });
        });
      };

      const store = {
        getAllKeys: () => {
          flush();
          return createFakeRequest(() => [...storeData.keys()]);
        },
        getAll: () => {
          flush();
          return createFakeRequest(() => [...storeData.values()]);
        },
        put: (value: unknown, key?: string) => {
          if (key !== undefined) {
            pendingOps.push(() => {
              storeData.set(key, value);
            });
          }
          flush();
          return createFakeRequest(() => key);
        },
        delete: (key: string) => {
          pendingOps.push(() => {
            storeData.delete(key);
          });
          flush();
          return createFakeRequest(() => null);
        },
      };

      return Object.assign(txTarget, {
        objectStore: () => store,
      });
    },
  };

  const factory: IdbFactoryLike = {
    open: () => {
      if (opts.failOpen === true) {
        throw new DOMException("Storage disabled", "SecurityError");
      }
      const req = Object.assign(new EventTarget(), { result: fakeDb });
      queueMicrotask(() => {
        req.dispatchEvent(new Event("success"));
      });
      return req;
    },
  };

  return {
    indexedDb: factory,
    storeData,
  };
}

describe("query-persist", () => {
  it("classifies sessions.list and sessions.get query keys and ignores unrelated queries", () => {
    expect(classifyPersistableQueryKey(listKey())).toEqual({
      kind: "list",
      storageKey: "sessions:list",
    });
    expect(classifyPersistableQueryKey(sessionKey("topic-1"))).toEqual({
      kind: "session",
      sessionId: "topic-1",
      storageKey: "sessions:get:topic-1",
    });
    expect(
      classifyPersistableQueryKey([["brain", "list"], { type: "query" }]),
    ).toBeNull();
    expect(
      classifyPersistableQueryKey([
        ["sessions", "get"],
        { input: { sessionId: "" }, type: "query" },
      ]),
    ).toBeNull();
  });

  it("hydrates valid cached entries with updatedAt while pruning expired and > 8 oldest sessions", async () => {
    const now = 1_700_000_000_000;
    const dayMs = 24 * 60 * 60 * 1000;
    const entries: [string, unknown][] = [
      [
        "sessions:list",
        {
          key: "sessions:list",
          kind: "list",
          queryKey: listKey(),
          data: [{ id: "home", title: "Home" }],
          updatedAt: now - 60_000,
        },
      ],
      [
        "sessions:get:expired",
        {
          key: "sessions:get:expired",
          kind: "session",
          queryKey: sessionKey("expired"),
          data: { session: { id: "expired" }, messages: [] },
          updatedAt: now - 8 * dayMs,
        },
      ],
      ["sessions:get:corrupt", { bad: true }],
    ];

    for (let i = 1; i <= 10; i += 1) {
      entries.push([
        `sessions:get:s${String(i)}`,
        {
          key: `sessions:get:s${String(i)}`,
          kind: "session",
          queryKey: sessionKey(`s${String(i)}`),
          data: { session: { id: `s${String(i)}` }, messages: [] },
          updatedAt: now - (11 - i) * 1000,
        },
      ]);
    }

    const { indexedDb, storeData } = createFakeIndexedDb(entries);
    const qc = new QueryClient();

    const hydrated = await hydrateQueryCacheFromIdb(qc, {
      indexedDb,
      now: () => now,
    });

    expect(hydrated).toBe(9); // 1 list + 8 newest sessions
    expect(qc.getQueryData(listKey())).toEqual([{ id: "home", title: "Home" }]);
    expect(qc.getQueryState(listKey())?.dataUpdatedAt).toBe(now - 60_000);
    expect(qc.getQueryData(sessionKey("s10"))).toBeDefined();
    expect(qc.getQueryData(sessionKey("s3"))).toBeDefined();
    expect(qc.getQueryData(sessionKey("s2"))).toBeUndefined();
    expect(qc.getQueryData(sessionKey("s1"))).toBeUndefined();
    expect(qc.getQueryData(sessionKey("expired"))).toBeUndefined();

    // Expired, corrupt, and overflow sessions are pruned from IDB too.
    expect(storeData.has("sessions:get:expired")).toBe(false);
    expect(storeData.has("sessions:get:corrupt")).toBe(false);
    expect(storeData.has("sessions:get:s1")).toBe(false);
    expect(storeData.has("sessions:get:s2")).toBe(false);
    expect(storeData.has("sessions:get:s10")).toBe(true);
  });

  it("never overwrites fresher live query data already in QueryClient", async () => {
    const now = 1_700_000_000_000;
    const { indexedDb } = createFakeIndexedDb([
      [
        "sessions:list",
        {
          key: "sessions:list",
          kind: "list",
          queryKey: listKey(),
          data: [{ id: "stale" }],
          updatedAt: now - 5000,
        },
      ],
    ]);
    const qc = new QueryClient();
    qc.setQueryData(listKey(), [{ id: "fresh" }], { updatedAt: now });

    const hydrated = await hydrateQueryCacheFromIdb(qc, {
      indexedDb,
      now: () => now,
    });

    expect(hydrated).toBe(0);
    expect(qc.getQueryData(listKey())).toEqual([{ id: "fresh" }]);
  });

  it("persists cache updates via debounced writer and caps stored sessions to 8", async () => {
    let clock = 1_700_000_000_000;
    const { indexedDb, storeData } = createFakeIndexedDb();
    const qc = new QueryClient();

    const persistence = attachQueryPersistence(qc, {
      indexedDb,
      now: () => clock,
      debounceMs: 25,
    });
    await persistence.hydratePromise;

    qc.setQueryData(listKey(), [{ id: "home" }], { updatedAt: clock });
    for (let i = 1; i <= 10; i += 1) {
      clock += 100;
      qc.setQueryData(
        sessionKey(`topic-${String(i)}`),
        { id: `topic-${String(i)}` },
        { updatedAt: clock },
      );
    }
    // Unrelated query should never be persisted.
    qc.setQueryData([["settings", "get"], { type: "query" }], {
      theme: "dark",
    });

    await persistence.flush();

    expect(storeData.has("sessions:list")).toBe(true);
    const sessionKeys = [...storeData.keys()].filter((k) =>
      k.startsWith("sessions:get:"),
    );
    expect(sessionKeys).toHaveLength(8);
    expect(storeData.has("sessions:get:topic-1")).toBe(false);
    expect(storeData.has("sessions:get:topic-2")).toBe(false);
    expect(storeData.has("sessions:get:topic-10")).toBe(true);

    persistence.detach();
  });

  it("gracefully no-ops when IndexedDB is unavailable, blocked, or quota-aborted", async () => {
    const qc = new QueryClient();
    expect(await hydrateQueryCacheFromIdb(qc, { indexedDb: null })).toBe(0);

    const blocked = createFakeIndexedDb([], { failOpen: true });
    expect(
      await hydrateQueryCacheFromIdb(qc, { indexedDb: blocked.indexedDb }),
    ).toBe(0);

    const quotaFailed = createFakeIndexedDb([], { failWrites: true });
    const persistence = attachQueryPersistence(qc, {
      indexedDb: quotaFailed.indexedDb,
      debounceMs: 10,
    });
    await persistence.hydratePromise;
    qc.setQueryData(listKey(), [{ id: "home" }]);
    await expect(persistence.flush()).resolves.toBeUndefined();
    persistence.detach();
  });
});
