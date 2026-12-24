import { describe, expect, test } from "vitest";
import {
  createHiddenConsolesStore,
  HIDDEN_CONSOLES_MAX_AGE_MS,
  HIDDEN_CONSOLES_STORAGE_KEY,
} from "@shepherdjerred/console-ui/components/shell/hidden-consoles.ts";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

describe("createHiddenConsolesStore", () => {
  test("starts from the last answer and forgets it once nothing is hidden", () => {
    const storage = memoryStorage();
    createHiddenConsolesStore(storage).set(["agents"]);

    const next = createHiddenConsolesStore(storage);
    expect(next.ids()).toEqual(["agents"]);
    next.set([]);
    expect(createHiddenConsolesStore(storage).ids()).toEqual([]);
    expect(storage.getItem(HIDDEN_CONSOLES_STORAGE_KEY)).toBeNull();
  });

  test("keeps a recent answer while Hub fails, and drops an old one", () => {
    const storage = memoryStorage();
    let time = 1_000_000;
    const now = () => time;
    const store = createHiddenConsolesStore(storage, now);
    store.set(["agents"]);

    time += HIDDEN_CONSOLES_MAX_AGE_MS - 1;
    store.keepRecent();
    expect(store.ids()).toEqual(["agents"]);
    expect(createHiddenConsolesStore(storage, now).ids()).toEqual(["agents"]);

    time += 1;
    expect(createHiddenConsolesStore(storage, now).ids()).toEqual([]);
    store.keepRecent();
    expect(store.ids()).toEqual([]);
    expect(storage.getItem(HIDDEN_CONSOLES_STORAGE_KEY)).toBeNull();
  });

  test("drops an answer saved in the future, after a clock change", () => {
    const storage = memoryStorage();
    let time = 1_000_000;
    const now = () => time;
    const store = createHiddenConsolesStore(storage, now);
    store.set(["agents"]);

    time -= 1;
    expect(createHiddenConsolesStore(storage, now).ids()).toEqual([]);
    store.keepRecent();
    expect(store.ids()).toEqual([]);
  });

  test("a failing tab takes the newer answer of another tab", () => {
    const storage = memoryStorage();
    let time = 1_000_000;
    const now = () => time;
    const failing = createHiddenConsolesStore(storage, now);
    failing.set(["agents"]);
    time += HIDDEN_CONSOLES_MAX_AGE_MS;
    createHiddenConsolesStore(storage, now).set(["agents", "media"]);

    failing.keepRecent();
    expect(failing.ids()).toEqual(["agents", "media"]);
    expect(createHiddenConsolesStore(storage, now).ids()).toEqual([
      "agents",
      "media",
    ]);
  });

  test("tells listeners about a changed answer only", () => {
    const store = createHiddenConsolesStore(memoryStorage());
    let calls = 0;
    const stop = store.subscribe(() => {
      calls += 1;
    });
    store.set(["agents"]);
    store.set(["agents"]);
    expect(calls).toBe(1);
    stop();
    store.set([]);
    expect(calls).toBe(1);
  });

  test("hides nothing when storage is corrupt or missing", () => {
    for (const stored of ["{not json", "[1]", '{"savedAt":1,"ids":[1]}']) {
      expect(
        createHiddenConsolesStore(
          memoryStorage({ [HIDDEN_CONSOLES_STORAGE_KEY]: stored }),
        ).ids(),
      ).toEqual([]);
    }
    expect(createHiddenConsolesStore(null).ids()).toEqual([]);
  });
});
