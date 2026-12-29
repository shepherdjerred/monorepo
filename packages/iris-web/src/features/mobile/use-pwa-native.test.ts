import { describe, expect, it, vi } from "vitest";
import {
  attachTranscriptKeyboardDismiss,
  createScreenWakeLockController,
  type WakeLockSentinelLike,
} from "#src/features/mobile/use-pwa-native.ts";

class MiniTarget {
  private readonly map = new Map<string, Set<(event: Event) => void>>();

  addEventListener(type: string, listener: (event: Event) => void): void {
    const set = this.map.get(type) ?? new Set<(event: Event) => void>();
    set.add(listener);
    this.map.set(type, set);
  }

  removeEventListener(type: string, listener: (event: Event) => void): void {
    this.map.get(type)?.delete(listener);
  }

  emit(type: string, props: Record<string, unknown> = {}): void {
    const set = this.map.get(type);
    if (set === undefined) return;
    const event = new Event(type);
    for (const [key, value] of Object.entries(props)) {
      Object.defineProperty(event, key, { value, configurable: true });
    }
    for (const listener of set) {
      listener(event);
    }
  }

  listenerCount(type: string): number {
    return this.map.get(type)?.size ?? 0;
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("createScreenWakeLockController", () => {
  it("acquires wake lock when active, re-acquires on visibilitychange, and releases on deactivation", async () => {
    const vis = new MiniTarget();
    let visible = true;
    const sentinels: {
      released: boolean;
      releaseSpy: ReturnType<typeof vi.fn>;
      listeners: Set<() => void>;
    }[] = [];

    const requestSpy = vi.fn(() => {
      const listeners = new Set<() => void>();
      const entry = {
        released: false,
        releaseSpy: vi.fn(() => {
          entry.released = true;
          return Promise.resolve();
        }),
        listeners,
      };
      sentinels.push(entry);
      const sentinel: WakeLockSentinelLike = {
        get released() {
          return entry.released;
        },
        release: entry.releaseSpy,
        addEventListener: (_t, fn) => {
          listeners.add(fn);
        },
        removeEventListener: (_t, fn) => {
          listeners.delete(fn);
        },
      };
      return Promise.resolve(sentinel);
    });

    const controller = createScreenWakeLockController({
      wakeLock: { request: requestSpy },
      visibilityTarget: {
        addEventListener: (t, fn) => {
          vis.addEventListener(t, fn);
        },
        removeEventListener: (t, fn) => {
          vis.removeEventListener(t, fn);
        },
      },
      isVisible: () => visible,
    });

    controller.setActive(true);
    await flushMicrotasks();
    expect(requestSpy).toHaveBeenCalledTimes(1);
    expect(requestSpy).toHaveBeenCalledWith("screen");

    // Simulate OS releasing wake lock when backgrounded, then returning to foreground.
    visible = false;
    const first = sentinels[0];
    if (first !== undefined) {
      first.released = true;
      for (const fn of first.listeners) fn();
    }
    vis.emit("visibilitychange");
    await flushMicrotasks();
    expect(requestSpy).toHaveBeenCalledTimes(1);

    visible = true;
    vis.emit("visibilitychange");
    await flushMicrotasks();
    expect(requestSpy).toHaveBeenCalledTimes(2);

    // Deactivating releases the active sentinel cleanly.
    controller.setActive(false);
    expect(sentinels[1]?.releaseSpy).toHaveBeenCalledTimes(1);

    controller.destroy();
    expect(vis.listenerCount("visibilitychange")).toBe(0);
  });

  it("swallows NotAllowedError rejections and releases late sentinels after destroy", async () => {
    const failingController = createScreenWakeLockController({
      wakeLock: {
        request: () =>
          Promise.reject(new DOMException("Low power mode", "NotAllowedError")),
      },
      visibilityTarget: null,
      isVisible: () => true,
    });
    failingController.setActive(true);
    await flushMicrotasks();
    failingController.destroy();

    const deferred = Promise.withResolvers<WakeLockSentinelLike>();
    const lateRelease = vi.fn(() => Promise.resolve());
    const raceController = createScreenWakeLockController({
      wakeLock: { request: () => deferred.promise },
      visibilityTarget: null,
      isVisible: () => true,
    });
    raceController.setActive(true);
    raceController.destroy();

    deferred.resolve({ released: false, release: lateRelease });
    await flushMicrotasks();
    expect(lateRelease).toHaveBeenCalledTimes(1);
  });
});

function makeDoc(opts: { keyboardOpen: boolean; composerFocused: boolean }) {
  const blur = vi.fn();
  const composer = { id: "iris-composer-input", blur };
  const doc = {
    documentElement: {
      dataset: { keyboardOpen: opts.keyboardOpen ? "true" : "false" },
    },
    activeElement: opts.composerFocused ? composer : null,
    querySelector: (selector: string) =>
      selector === "#iris-composer-input" ? composer : null,
  };
  return { doc, blur };
}

describe("attachTranscriptKeyboardDismiss", () => {
  it("blurs #iris-composer-input on downward vertical drag > 44px outside composer", () => {
    const host = new MiniTarget();
    const { doc, blur } = makeDoc({
      keyboardOpen: true,
      composerFocused: true,
    });
    const transcriptTarget = { closest: () => null };

    const detach = attachTranscriptKeyboardDismiss(host, doc);

    host.emit("touchstart", {
      target: transcriptTarget,
      touches: [{ identifier: 1, clientX: 180, clientY: 200 }],
    });
    host.emit("touchmove", {
      target: transcriptTarget,
      touches: [{ identifier: 1, clientX: 188, clientY: 252 }],
    });

    expect(blur).toHaveBeenCalledTimes(1);
    detach();
    expect(host.listenerCount("touchstart")).toBe(0);
    expect(host.listenerCount("pointerdown")).toBe(0);
  });

  it("ignores horizontal swipes, upward drags, composer targets, mouse pointers, and closed keyboards", () => {
    const host = new MiniTarget();
    const { doc, blur } = makeDoc({
      keyboardOpen: true,
      composerFocused: false,
    });
    const transcriptTarget = { closest: () => null };
    const composerTarget = { closest: () => ({}) };

    const detach = attachTranscriptKeyboardDismiss(host, doc);

    // 1. Horizontal swipe
    host.emit("touchstart", {
      target: transcriptTarget,
      touches: [{ identifier: 1, clientX: 100, clientY: 200 }],
    });
    host.emit("touchmove", {
      target: transcriptTarget,
      touches: [{ identifier: 1, clientX: 180, clientY: 250 }],
    });
    host.emit("touchend");

    // 2. Upward drag
    host.emit("touchstart", {
      target: transcriptTarget,
      touches: [{ identifier: 2, clientX: 100, clientY: 300 }],
    });
    host.emit("touchmove", {
      target: transcriptTarget,
      touches: [{ identifier: 2, clientX: 100, clientY: 210 }],
    });
    host.emit("touchend");

    // 3. Drag starting inside composer
    host.emit("touchstart", {
      target: composerTarget,
      touches: [{ identifier: 3, clientX: 100, clientY: 500 }],
    });
    host.emit("touchmove", {
      target: composerTarget,
      touches: [{ identifier: 3, clientX: 100, clientY: 580 }],
    });
    host.emit("touchend");

    // 4. Mouse pointer drag
    host.emit("pointerdown", {
      target: transcriptTarget,
      pointerType: "mouse",
      pointerId: 4,
      clientX: 100,
      clientY: 200,
    });
    host.emit("pointermove", {
      target: transcriptTarget,
      pointerType: "mouse",
      pointerId: 4,
      clientX: 100,
      clientY: 300,
    });
    host.emit("pointerup", { pointerId: 4 });

    expect(blur).not.toHaveBeenCalled();

    // 5. Touch pointer drag works when keyboardOpen is false but composer is focused
    const closedHost = new MiniTarget();
    const { doc: focusedOnlyDoc, blur: focusedBlur } = makeDoc({
      keyboardOpen: false,
      composerFocused: true,
    });
    const detachFocused = attachTranscriptKeyboardDismiss(
      closedHost,
      focusedOnlyDoc,
    );
    closedHost.emit("pointerdown", {
      target: transcriptTarget,
      pointerType: "touch",
      pointerId: 9,
      clientX: 120,
      clientY: 200,
    });
    closedHost.emit("pointermove", {
      target: transcriptTarget,
      pointerType: "touch",
      pointerId: 9,
      clientX: 125,
      clientY: 260,
    });
    expect(focusedBlur).toHaveBeenCalledTimes(1);

    detach();
    detachFocused();
  });
});
