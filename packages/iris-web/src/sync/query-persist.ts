import type { QueryClient } from "@tanstack/react-query";
import { z } from "zod";

export const QUERY_CACHE_DB_NAME = "iris-query-cache-v1";
const STORE_NAME = "queries";
const DEFAULT_MAX_SESSIONS = 8;
const DEFAULT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_DEBOUNCE_MS = 800;

const PersistedEntrySchema = z.object({
  key: z.string().min(1),
  kind: z.enum(["list", "session"]),
  queryKey: z.array(z.unknown()).min(1),
  data: z.unknown(),
  updatedAt: z.number().nonnegative(),
});

type PersistedEntry = z.infer<typeof PersistedEntrySchema>;

type ClassifiedQuery =
  | { readonly kind: "list"; readonly storageKey: "sessions:list" }
  | {
      readonly kind: "session";
      readonly sessionId: string;
      readonly storageKey: string;
    };

type IdbRequestLike<T> = EventTarget & { readonly result: T };

type IdbObjectStoreLike = {
  readonly getAllKeys: () => IdbRequestLike<readonly unknown[]>;
  readonly getAll: () => IdbRequestLike<readonly unknown[]>;
  readonly put: (value: unknown, key?: string) => unknown;
  readonly delete: (key: string) => unknown;
};

type IdbTransactionLike = EventTarget & {
  readonly objectStore: (name: string) => IdbObjectStoreLike;
};

type IdbDatabaseLike = {
  readonly objectStoreNames: { readonly contains: (name: string) => boolean };
  readonly createObjectStore: (name: string) => unknown;
  readonly transaction: (
    name: string,
    mode?: IDBTransactionMode,
  ) => IdbTransactionLike;
};

export type IdbFactoryLike = {
  readonly open: (
    name: string,
    version?: number,
  ) => IdbRequestLike<IdbDatabaseLike>;
};

export type QueryPersistOptions = {
  readonly indexedDb?: IdbFactoryLike | null | undefined;
  readonly now?: (() => number) | undefined;
  readonly debounceMs?: number | undefined;
  readonly maxSessions?: number | undefined;
  readonly maxAgeMs?: number | undefined;
};

const SessionsListMetaSchema = z
  .object({ input: z.undefined().optional() })
  .loose();

const SessionsGetMetaSchema = z.object({
  input: z.object({ sessionId: z.string().min(1) }),
});

export function classifyPersistableQueryKey(
  queryKey: readonly unknown[],
): ClassifiedQuery | null {
  const path = queryKey[0];
  if (!Array.isArray(path) || path.length !== 2 || path[0] !== "sessions") {
    return null;
  }
  const meta = queryKey[1];
  if (path[1] === "list") {
    if (meta !== undefined && !SessionsListMetaSchema.safeParse(meta).success) {
      return null;
    }
    return { kind: "list", storageKey: "sessions:list" };
  }
  if (path[1] !== "get") return null;
  const parsed = SessionsGetMetaSchema.safeParse(meta);
  if (!parsed.success) return null;
  const { sessionId } = parsed.data.input;
  return {
    kind: "session",
    sessionId,
    storageKey: `sessions:get:${sessionId}`,
  };
}

function resolveIdbFactory(
  options?: QueryPersistOptions,
): IdbFactoryLike | null {
  if (options?.indexedDb !== undefined) return options.indexedDb;
  return typeof indexedDB === "undefined" ? null : indexedDB;
}

function openCacheDb(
  factory: IdbFactoryLike | null,
): Promise<IdbDatabaseLike | null> {
  if (factory === null) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const settle = (db: IdbDatabaseLike | null) => {
      if (settled) return;
      settled = true;
      resolve(db);
    };
    try {
      const request = factory.open(QUERY_CACHE_DB_NAME, 1);
      const once: AddEventListenerOptions = { once: true };
      request.addEventListener(
        "upgradeneeded",
        () => {
          const database = request.result;
          if (!database.objectStoreNames.contains(STORE_NAME)) {
            database.createObjectStore(STORE_NAME);
          }
        },
        once,
      );
      request.addEventListener(
        "success",
        () => {
          settle(request.result);
        },
        once,
      );
      request.addEventListener(
        "error",
        () => {
          settle(null);
        },
        once,
      );
    } catch {
      settle(null);
    }
  });
}

function readAllRecords(
  db: IdbDatabaseLike,
): Promise<readonly [string, unknown][]> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const keysReq = store.getAllKeys();
      const valsReq = store.getAll();
      tx.addEventListener("complete", () => {
        const pairs: [string, unknown][] = [];
        const keys = keysReq.result;
        const vals = valsReq.result;
        for (let i = 0; i < keys.length; i += 1) {
          const key = keys[i];
          if (typeof key === "string") pairs.push([key, vals[i]]);
        }
        resolve(pairs);
      });
      tx.addEventListener("error", () => {
        resolve([]);
      });
      tx.addEventListener("abort", () => {
        resolve([]);
      });
    } catch {
      resolve([]);
    }
  });
}

function writeMutations(
  db: IdbDatabaseLike,
  puts: ReadonlyMap<string, PersistedEntry>,
  deletes: ReadonlySet<string>,
): Promise<void> {
  if (puts.size === 0 && deletes.size === 0) return Promise.resolve();
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      for (const key of deletes) store.delete(key);
      for (const [key, entry] of puts) store.put(entry, key);
      tx.addEventListener("complete", () => {
        resolve();
      });
      tx.addEventListener("error", () => {
        resolve();
      });
      tx.addEventListener("abort", () => {
        resolve();
      });
    } catch {
      resolve();
    }
  });
}

function partitionEntries(
  rawPairs: readonly [string, unknown][],
  nowMs: number,
  maxSessions: number,
  maxAgeMs: number,
): {
  readonly kept: readonly PersistedEntry[];
  readonly staleKeys: ReadonlySet<string>;
} {
  const staleKeys = new Set<string>();
  const validLists: PersistedEntry[] = [];
  const validSessions: PersistedEntry[] = [];

  for (const [storageKey, raw] of rawPairs) {
    const parsed = PersistedEntrySchema.safeParse(raw);
    if (
      !parsed.success ||
      parsed.data.key !== storageKey ||
      classifyPersistableQueryKey(parsed.data.queryKey) === null ||
      nowMs - parsed.data.updatedAt > maxAgeMs
    ) {
      staleKeys.add(storageKey);
      continue;
    }
    if (parsed.data.kind === "list") validLists.push(parsed.data);
    else validSessions.push(parsed.data);
  }

  validSessions.sort((a, b) => b.updatedAt - a.updatedAt);
  const keptSessions = validSessions.slice(0, maxSessions);
  for (const dropped of validSessions.slice(maxSessions)) {
    staleKeys.add(dropped.key);
  }

  return { kept: [...validLists, ...keptSessions], staleKeys };
}

export async function hydrateQueryCacheFromIdb(
  queryClient: QueryClient,
  options?: QueryPersistOptions,
): Promise<number> {
  const db = await openCacheDb(resolveIdbFactory(options));
  if (db === null) return 0;

  const nowMs = (options?.now ?? Date.now)();
  const maxSessions = options?.maxSessions ?? DEFAULT_MAX_SESSIONS;
  const maxAgeMs = options?.maxAgeMs ?? DEFAULT_MAX_AGE_MS;

  const rawPairs = await readAllRecords(db);
  const { kept, staleKeys } = partitionEntries(
    rawPairs,
    nowMs,
    maxSessions,
    maxAgeMs,
  );

  let hydratedCount = 0;
  for (const entry of kept) {
    const existing = queryClient.getQueryState(entry.queryKey);
    if (existing !== undefined && existing.dataUpdatedAt >= entry.updatedAt) {
      continue;
    }
    queryClient.setQueryData(entry.queryKey, entry.data, {
      updatedAt: entry.updatedAt,
    });
    hydratedCount += 1;
  }

  if (staleKeys.size > 0) {
    await writeMutations(db, new Map(), staleKeys);
  }
  return hydratedCount;
}

export function attachQueryPersistence(
  queryClient: QueryClient,
  options?: QueryPersistOptions,
): {
  readonly hydratePromise: Promise<number>;
  readonly flush: () => Promise<void>;
  readonly detach: () => void;
} {
  const factory = resolveIdbFactory(options);
  const now = options?.now ?? Date.now;
  const debounceMs = options?.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const maxSessions = options?.maxSessions ?? DEFAULT_MAX_SESSIONS;
  const maxAgeMs = options?.maxAgeMs ?? DEFAULT_MAX_AGE_MS;

  const pendingPuts = new Map<string, PersistedEntry>();
  const pendingDeletes = new Set<string>();
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let detached = false;

  const flush = async (): Promise<void> => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (pendingPuts.size === 0 && pendingDeletes.size === 0) return;
    const puts = new Map(pendingPuts);
    const deletes = new Set(pendingDeletes);
    pendingPuts.clear();
    pendingDeletes.clear();

    const db = await openCacheDb(factory);
    if (db === null) return;

    const existing = await readAllRecords(db);
    const merged = new Map<string, unknown>(existing);
    for (const key of deletes) merged.delete(key);
    for (const [key, entry] of puts) merged.set(key, entry);

    const { staleKeys } = partitionEntries(
      [...merged.entries()],
      now(),
      maxSessions,
      maxAgeMs,
    );
    for (const staleKey of staleKeys) {
      puts.delete(staleKey);
      deletes.add(staleKey);
    }
    await writeMutations(db, puts, deletes);
  };

  const scheduleFlush = () => {
    if (detached || flushTimer !== null) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void flush();
    }, debounceMs);
  };

  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    if (detached) return;
    const rawKey: unknown = event.query.queryKey;
    if (!Array.isArray(rawKey)) return;
    const queryKey: readonly unknown[] = rawKey;
    const classified = classifyPersistableQueryKey(queryKey);
    if (classified === null) return;

    if (event.type === "removed") {
      pendingPuts.delete(classified.storageKey);
      pendingDeletes.add(classified.storageKey);
      scheduleFlush();
      return;
    }

    if (event.type !== "updated" && event.type !== "added") return;
    const rawData: unknown = event.query.state.data;
    const { status, dataUpdatedAt } = event.query.state;
    if (status !== "success" || rawData === undefined) return;

    pendingDeletes.delete(classified.storageKey);
    pendingPuts.set(classified.storageKey, {
      key: classified.storageKey,
      kind: classified.kind,
      queryKey: [...queryKey],
      data: rawData,
      updatedAt: dataUpdatedAt > 0 ? dataUpdatedAt : now(),
    });
    scheduleFlush();
  });

  const hydratePromise = hydrateQueryCacheFromIdb(queryClient, options);

  const detach = () => {
    detached = true;
    unsubscribe();
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    pendingPuts.clear();
    pendingDeletes.clear();
  };

  return { hydratePromise, flush, detach };
}
