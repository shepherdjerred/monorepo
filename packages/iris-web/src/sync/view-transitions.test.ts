import { afterEach, describe, expect, it, vi } from "vitest";

const { flushSyncMock } = vi.hoisted(() => ({
  flushSyncMock: vi.fn((fn: () => unknown) => fn()),
}));

vi.mock("react-dom", () => ({
  flushSync: flushSyncMock,
}));

import {
  prefersReducedMotion,
  runDocumentViewTransition,
  runScopedViewTransition,
  runSyncViewTransition,
  supportsDocumentViewTransition,
  supportsScopedViewTransition,
} from "#src/sync/view-transitions.ts";

function createDeferred() {
  return Promise.withResolvers<undefined>();
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

type GlobalKey = "document" | "Element" | "matchMedia";
const GLOBAL_KEYS: readonly GlobalKey[] = ["document", "Element", "matchMedia"];
const ORIGINAL_GLOBALS = new Map(
  GLOBAL_KEYS.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]),
);

function setGlobalValue(key: GlobalKey, value: unknown): void {
  Object.defineProperty(globalThis, key, {
    value,
    configurable: true,
    writable: true,
  });
}

function invokeStartVtCallback(arg: unknown): unknown {
  const cb: unknown =
    typeof arg === "function"
      ? arg
      : typeof arg === "object" && arg !== null
        ? Reflect.get(arg, "update")
        : null;
  return typeof cb === "function" ? Reflect.apply(cb, undefined, []) : null;
}

function setReducedMotion(matches: boolean): void {
  setGlobalValue(
    "matchMedia",
    vi.fn(() => ({ matches })),
  );
}

afterEach(() => {
  flushSyncMock.mockClear();
  for (const key of GLOBAL_KEYS) {
    const desc = ORIGINAL_GLOBALS.get(key);
    if (desc === undefined) Reflect.deleteProperty(globalThis, key);
    else Object.defineProperty(globalThis, key, desc);
  }
});

describe("feature detection helpers", () => {
  it("detects document.startViewTransition, prefers-reduced-motion, and Element.prototype", () => {
    Reflect.deleteProperty(globalThis, "document");
    Reflect.deleteProperty(globalThis, "matchMedia");
    Reflect.deleteProperty(globalThis, "Element");
    expect(supportsDocumentViewTransition()).toBe(false);
    expect(prefersReducedMotion()).toBe(false);
    expect(supportsScopedViewTransition()).toBe(false);

    setGlobalValue("document", {});
    expect(supportsDocumentViewTransition()).toBe(false);
    setGlobalValue("document", { startViewTransition: vi.fn() });
    expect(supportsDocumentViewTransition()).toBe(true);

    setReducedMotion(false);
    expect(prefersReducedMotion()).toBe(false);
    setReducedMotion(true);
    expect(prefersReducedMotion()).toBe(true);

    class WithoutScoped {
      readonly tagName = "DIV";
    }
    setGlobalValue("Element", WithoutScoped);
    expect(supportsScopedViewTransition()).toBe(false);

    class WithScoped {
      startViewTransition = vi.fn();
    }
    Object.defineProperty(WithScoped.prototype, "startViewTransition", {
      value: vi.fn(),
      configurable: true,
      writable: true,
    });
    setGlobalValue("Element", WithScoped);
    expect(supportsScopedViewTransition()).toBe(true);
  });
});

describe("runDocumentViewTransition", () => {
  it("runs synchronously when unsupported or reduced motion is enabled", () => {
    setGlobalValue("document", {});
    setReducedMotion(false);
    const events: string[] = [];
    const focusSpy = vi.fn(() => {
      events.push("focus");
    });

    runDocumentViewTransition(
      () => {
        events.push("update");
      },
      {
        types: ["chat-switch"],
        focusTarget: () => ({ focus: focusSpy }),
        onFinished: () => {
          events.push("finished");
        },
      },
    );
    expect(events).toEqual(["update", "focus", "finished"]);
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });

    const startViewTransition = vi.fn();
    setGlobalValue("document", { startViewTransition });
    setReducedMotion(true);
    const update = vi.fn();
    const onFinished = vi.fn();
    runDocumentViewTransition(update, {
      types: ["route-nav"],
      focusTarget: () => ({ focus: focusSpy }),
      onFinished,
    });
    expect(startViewTransition).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(1);
    expect(focusSpy).toHaveBeenCalledTimes(2);
    expect(onFinished).toHaveBeenCalledTimes(1);
  });

  it("forwards types, catches ready rejections, and finalizes after finished resolves", async () => {
    const ready = createDeferred();
    const finished = createDeferred();
    const calls: unknown[] = [];
    const startViewTransition = vi.fn((arg: unknown) => {
      calls.push(arg);
      invokeStartVtCallback(arg);
      return { ready: ready.promise, finished: finished.promise };
    });

    setGlobalValue("document", { startViewTransition });
    setReducedMotion(false);
    const update = vi.fn();
    const focusSpy = vi.fn();
    const onFinished = vi.fn();

    runDocumentViewTransition(update, {
      types: ["chat-switch", "forward"],
      focusTarget: () => ({ focus: focusSpy }),
      onFinished,
    });

    expect(startViewTransition).toHaveBeenCalledTimes(1);
    const firstArg = calls[0];
    expect(
      typeof firstArg === "object" &&
        firstArg !== null &&
        Reflect.get(firstArg, "types"),
    ).toEqual(["chat-switch", "forward"]);
    expect(update).toHaveBeenCalledTimes(1);
    expect(focusSpy).not.toHaveBeenCalled();
    expect(onFinished).not.toHaveBeenCalled();

    ready.reject(new Error("Transition skipped"));
    await flushMicrotasks();
    expect(onFinished).not.toHaveBeenCalled();
    finished.resolve(undefined);
    await flushMicrotasks();
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
    expect(onFinished).toHaveBeenCalledTimes(1);
  });

  it("falls back to function overload when engine rejects { update, types }", async () => {
    const finished = createDeferred();
    const startViewTransition = vi.fn((arg: unknown) => {
      if (typeof arg !== "function") {
        throw new TypeError("Callback must be a function");
      }
      Reflect.apply(arg, undefined, []);
      return { ready: Promise.resolve(), finished: finished.promise };
    });

    setGlobalValue("document", { startViewTransition });
    setReducedMotion(false);
    const update = vi.fn();
    const onFinished = vi.fn();

    runDocumentViewTransition(update, { types: ["chat-switch"], onFinished });
    expect(startViewTransition).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenCalledTimes(1);
    finished.reject(new Error("aborted"));
    await flushMicrotasks();
    expect(onFinished).toHaveBeenCalledTimes(1);
  });

  it("propagates async update Promises to startViewTransition", async () => {
    const updateDone = createDeferred();
    const finished = createDeferred();
    let capturedPromise: unknown;
    const startViewTransition = vi.fn((arg: unknown) => {
      capturedPromise = invokeStartVtCallback(arg);
      return { ready: Promise.resolve(), finished: finished.promise };
    });

    setGlobalValue("document", { startViewTransition });
    setReducedMotion(false);
    const onFinished = vi.fn();
    runDocumentViewTransition(
      async () => {
        await updateDone.promise;
      },
      { types: ["lightbox-open"], onFinished },
    );

    expect(capturedPromise).toBeInstanceOf(Promise);
    let resolved = false;
    void Promise.resolve(capturedPromise).then(() => {
      resolved = true;
    });
    await flushMicrotasks();
    expect(resolved).toBe(false);
    expect(onFinished).not.toHaveBeenCalled();
    updateDone.resolve(undefined);
    await flushMicrotasks();
    expect(resolved).toBe(true);
    finished.resolve(undefined);
    await flushMicrotasks();
    expect(onFinished).toHaveBeenCalledTimes(1);
  });

  it("awaits async update before finalizing when bypassed", async () => {
    const pending = createDeferred();
    setGlobalValue("document", {});
    setReducedMotion(false);
    const events: string[] = [];

    runDocumentViewTransition(
      async () => {
        events.push("start");
        await pending.promise;
        events.push("done");
      },
      {
        focusTarget: () => ({
          focus: () => {
            events.push("focus");
          },
        }),
        onFinished: () => {
          events.push("finished");
        },
      },
    );
    await flushMicrotasks();
    expect(events).toEqual(["start"]);
    pending.resolve(undefined);
    await flushMicrotasks();
    expect(events).toEqual(["start", "done", "focus", "finished"]);

    const rejected = createDeferred();
    setGlobalValue("document", { startViewTransition: vi.fn() });
    setReducedMotion(true);
    const reducedFinished = vi.fn();
    runDocumentViewTransition(
      async () => {
        await rejected.promise;
      },
      { onFinished: reducedFinished },
    );
    expect(reducedFinished).not.toHaveBeenCalled();
    rejected.reject(new Error("decode failed"));
    await flushMicrotasks();
    expect(reducedFinished).toHaveBeenCalledTimes(1);
  });
});

describe("runSyncViewTransition", () => {
  it("wraps update in flushSync inside startViewTransition and bypasses flushSync when disabled", async () => {
    const finished = createDeferred();
    const order: string[] = [];
    flushSyncMock.mockImplementationOnce((fn: () => unknown) => {
      order.push("flushSync:before");
      const out = fn();
      order.push("flushSync:after");
      return out;
    });
    const startViewTransition = vi.fn((arg: unknown) => {
      order.push("vt:start");
      invokeStartVtCallback(arg);
      return { ready: Promise.resolve(), finished: finished.promise };
    });

    setGlobalValue("document", { startViewTransition });
    setReducedMotion(false);
    const onFinished = vi.fn();
    runSyncViewTransition(
      () => {
        order.push("update");
      },
      { types: ["workbench-toggle"], onFinished },
    );
    expect(order).toEqual([
      "vt:start",
      "flushSync:before",
      "update",
      "flushSync:after",
    ]);
    expect(flushSyncMock).toHaveBeenCalledTimes(1);
    expect(onFinished).not.toHaveBeenCalled();
    finished.resolve(undefined);
    await flushMicrotasks();
    expect(onFinished).toHaveBeenCalledTimes(1);

    flushSyncMock.mockClear();
    const update = vi.fn();
    const bypassFinished = vi.fn();
    setGlobalValue("document", {});
    runSyncViewTransition(update, {
      types: ["tab-switch"],
      onFinished: bypassFinished,
    });
    expect(flushSyncMock).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(1);
    expect(bypassFinished).toHaveBeenCalledTimes(1);

    const reducedStart = vi.fn();
    setGlobalValue("document", { startViewTransition: reducedStart });
    setReducedMotion(true);
    runSyncViewTransition(update, {
      types: ["theme-fade"],
      onFinished: bypassFinished,
    });
    expect(reducedStart).not.toHaveBeenCalled();
    expect(flushSyncMock).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(2);
    expect(bypassFinished).toHaveBeenCalledTimes(2);
  });
});

describe("runScopedViewTransition", () => {
  it("strictly requires Element.prototype support, catches ready, and respects bypasses", async () => {
    class WithoutScoped {
      readonly tagName = "DIV";
    }
    const docStart = vi.fn();
    setGlobalValue("Element", WithoutScoped);
    setGlobalValue("document", { startViewTransition: docStart });
    setReducedMotion(false);

    const update = vi.fn();
    runScopedViewTransition({}, update);
    expect(update).toHaveBeenCalledTimes(1);
    expect(docStart).not.toHaveBeenCalled();

    const ready = createDeferred();
    const scopedStart = vi.fn((cb: () => void) => {
      cb();
      return { ready: ready.promise, finished: Promise.resolve() };
    });
    class WithScoped {
      startViewTransition(cb: () => void) {
        return scopedStart(cb);
      }
    }
    setGlobalValue("Element", WithScoped);

    const scopeEl = new WithScoped();
    runScopedViewTransition(scopeEl, update);
    expect(scopedStart).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(2);
    expect(docStart).not.toHaveBeenCalled();

    ready.reject(new Error("Superseded scoped transition"));
    await flushMicrotasks();

    runScopedViewTransition(null, update);
    setReducedMotion(true);
    runScopedViewTransition(scopeEl, update);
    expect(update).toHaveBeenCalledTimes(4);
    expect(scopedStart).toHaveBeenCalledTimes(1);
  });
});
