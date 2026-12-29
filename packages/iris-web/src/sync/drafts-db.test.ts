import { afterEach, describe, expect, it, vi } from "vitest";
import {
  listDraftSessionIds,
  loadDraft,
  saveDraft,
  subscribeDraftChanges,
} from "#src/sync/drafts-db.ts";

function createFakeRequest<T>(compute: () => T): EventTarget & { result?: T } {
  const req: EventTarget & { result?: T } = new EventTarget();
  queueMicrotask(() => {
    req.result = compute();
    req.dispatchEvent(new Event("success"));
  });
  return req;
}

function createFakeIndexedDb(initialEntries: readonly [string, string][]) {
  const storeData = new Map<string, string>(initialEntries);

  const fakeDb = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => ({}),
    transaction: () => {
      const txTarget = new EventTarget();
      const pendingOps: (() => void)[] = [];
      let scheduled = false;
      const flush = () => {
        if (scheduled) return;
        scheduled = true;
        queueMicrotask(() => {
          for (const op of pendingOps) op();
          queueMicrotask(() => {
            txTarget.dispatchEvent(new Event("complete"));
          });
        });
      };

      const store = {
        get: (key: string) => {
          flush();
          return createFakeRequest(() => storeData.get(key));
        },
        put: (value: string, key: string) => {
          pendingOps.push(() => {
            storeData.set(key, value);
          });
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
        getAllKeys: () => {
          flush();
          return createFakeRequest(() => [...storeData.keys()]);
        },
        getAll: () => {
          flush();
          return createFakeRequest(() => [...storeData.values()]);
        },
      };

      return Object.assign(txTarget, {
        objectStore: () => store,
      });
    },
  };

  const fakeIndexedDb = {
    open: () => {
      const req = Object.assign(new EventTarget(), { result: fakeDb });
      queueMicrotask(() => {
        req.dispatchEvent(new Event("success"));
      });
      return req;
    },
  };

  return { fakeIndexedDb, storeData };
}

describe("drafts-db", () => {
  const touchedSessions = new Set<string>();

  afterEach(async () => {
    vi.unstubAllGlobals();
    for (const id of touchedSessions) {
      await saveDraft(id, "");
    }
    touchedSessions.clear();
  });

  it("notifies same-tab subscribers and lists non-empty drafts", async () => {
    const sessionId = "topic-save-test";
    touchedSessions.add(sessionId);
    const events: [string, string][] = [];
    const unsubscribe = subscribeDraftChanges((id, text) => {
      events.push([id, text]);
    });

    await saveDraft(sessionId, "Check deployment logs");
    unsubscribe();

    expect(events).toEqual([[sessionId, "Check deployment logs"]]);
    expect(await loadDraft(sessionId)).toBe("Check deployment logs");
    const ids = await listDraftSessionIds();
    expect([...ids]).toContain(sessionId);
  });

  it("clears draft and notifies same-tab subscriber when emptied with empty string", async () => {
    const sessionId = "topic-clear-empty-test";
    touchedSessions.add(sessionId);
    await saveDraft(sessionId, "Draft before clearing");

    const events: [string, string][] = [];
    const unsubscribe = subscribeDraftChanges((id, text) => {
      events.push([id, text]);
    });

    await saveDraft(sessionId, "");
    unsubscribe();

    expect(events).toEqual([[sessionId, ""]]);
    expect(await loadDraft(sessionId)).toBe("");
    const ids = await listDraftSessionIds();
    expect(ids.has(sessionId)).toBe(false);
  });

  it("treats whitespace-only input as cleared and notifies same-tab subscriber with empty string", async () => {
    const sessionId = "topic-clear-whitespace-test";
    touchedSessions.add(sessionId);
    await saveDraft(sessionId, "Draft before whitespace clear");

    const events: [string, string][] = [];
    const unsubscribe = subscribeDraftChanges((id, text) => {
      events.push([id, text]);
    });

    await saveDraft(sessionId, "   \n  ");
    unsubscribe();

    expect(events).toEqual([[sessionId, ""]]);
    expect(await loadDraft(sessionId)).toBe("");
    const ids = await listDraftSessionIds();
    expect(ids.has(sessionId)).toBe(false);
  });

  it("filters whitespace-only IndexedDB records out of listDraftSessionIds and deletes cleared keys", async () => {
    const { fakeIndexedDb, storeData } = createFakeIndexedDb([
      ["idb-valid", "Keep me"],
      ["idb-spaces", "   \n\t  "],
      ["idb-empty", ""],
    ]);
    vi.stubGlobal("indexedDB", fakeIndexedDb);

    const initialIds = await listDraftSessionIds();
    expect([...initialIds]).toEqual(["idb-valid"]);

    await saveDraft("idb-valid", "   \n  ");
    expect(storeData.has("idb-valid")).toBe(false);
    expect([...(await listDraftSessionIds())]).toEqual([]);
  });
});
