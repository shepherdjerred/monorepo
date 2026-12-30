import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPwaShellController,
  decodeBase64UrlToUint8Array,
  encodePushKey,
  syncAppBadge,
} from "#src/sync/pwa-shell.ts";

class MiniEmitter {
  private readonly handlers = new Map<string, Set<() => void>>();

  addEventListener(type: string, listener: () => void): void {
    const existing = this.handlers.get(type) ?? new Set<() => void>();
    existing.add(listener);
    this.handlers.set(type, existing);
  }

  removeEventListener(type: string, listener: () => void): void {
    this.handlers.get(type)?.delete(listener);
  }

  emit(type: string): void {
    const set = this.handlers.get(type);
    if (set === undefined) return;
    for (const listener of set) listener();
  }
}

describe("decodeBase64UrlToUint8Array", () => {
  it("decodes unpadded URL-safe base64 into an ArrayBuffer-backed Uint8Array", () => {
    const expected = new Uint8Array([0, 251, 255, 192, 65, 90]);
    const encoded = encodePushKey(expected.buffer);
    expect(encoded).not.toContain("+");
    expect(encoded).not.toContain("/");
    expect(encoded).not.toContain("=");

    const decoded = decodeBase64UrlToUint8Array(encoded);
    expect(decoded.buffer).toBeInstanceOf(ArrayBuffer);
    expect([...decoded]).toEqual([...expected]);
  });
});

describe("syncAppBadge", () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, "setAppBadge");
    Reflect.deleteProperty(navigator, "clearAppBadge");
  });

  it("calls setAppBadge for positive counts and clearAppBadge for zero", () => {
    const setAppBadge = vi.fn(() => Promise.resolve());
    const clearAppBadge = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "setAppBadge", {
      value: setAppBadge,
      configurable: true,
    });
    Object.defineProperty(navigator, "clearAppBadge", {
      value: clearAppBadge,
      configurable: true,
    });

    syncAppBadge(4);
    expect(setAppBadge).toHaveBeenCalledWith(4);
    expect(clearAppBadge).not.toHaveBeenCalled();

    syncAppBadge(0);
    expect(clearAppBadge).toHaveBeenCalledTimes(1);
  });
});

describe("createPwaShellController", () => {
  it("tracks SW registration, updatefound -> installed -> SKIP_WAITING reload, and online/offline", async () => {
    const netTarget = new MiniEmitter();
    const visTarget = new MiniEmitter();
    const swEmitter = new MiniEmitter();
    const regEmitter = new MiniEmitter();
    const workerEmitter = new MiniEmitter();
    const posted: unknown[] = [];
    const updateSpy = vi.fn(() => Promise.resolve());

    const installingWorker = {
      state: "installing",
      postMessage: (msg: unknown) => {
        posted.push(msg);
      },
      addEventListener: (type: "statechange", fn: () => void) => {
        workerEmitter.addEventListener(type, fn);
      },
      removeEventListener: (type: "statechange", fn: () => void) => {
        workerEmitter.removeEventListener(type, fn);
      },
    };

    const registration: {
      waiting: typeof installingWorker | null;
      installing: typeof installingWorker | null;
      update: () => Promise<void>;
      addEventListener: (type: "updatefound", fn: () => void) => void;
      removeEventListener: (type: "updatefound", fn: () => void) => void;
    } = {
      waiting: null,
      installing: null,
      update: updateSpy,
      addEventListener: (type: "updatefound", fn: () => void) => {
        regEmitter.addEventListener(type, fn);
      },
      removeEventListener: (type: "updatefound", fn: () => void) => {
        regEmitter.removeEventListener(type, fn);
      },
    };

    const registerSpy = vi.fn(() => Promise.resolve(registration));
    const reloadSpy = vi.fn();

    const controller = createPwaShellController({
      serviceWorker: {
        controller: { id: "active-v1" },
        register: registerSpy,
        addEventListener: (type, fn) => {
          swEmitter.addEventListener(type, fn);
        },
        removeEventListener: (type, fn) => {
          swEmitter.removeEventListener(type, fn);
        },
      },
      networkTarget: {
        addEventListener: (type, fn) => {
          netTarget.addEventListener(type, fn);
        },
        removeEventListener: (type, fn) => {
          netTarget.removeEventListener(type, fn);
        },
      },
      visibilityTarget: {
        addEventListener: (type, fn) => {
          visTarget.addEventListener(type, fn);
        },
        removeEventListener: (type, fn) => {
          visTarget.removeEventListener(type, fn);
        },
      },
      isVisible: () => true,
      isOnline: () => true,
      isStandalone: () => false,
      reload: reloadSpy,
    });

    await controller.register();
    expect(registerSpy).toHaveBeenCalledWith("/iris-sw.js", { scope: "/" });
    expect(controller.getSnapshot().swRegistered).toBe(true);
    expect(controller.getSnapshot().updateAvailable).toBe(false);

    // Returning to foreground triggers SW update check automatically
    visTarget.emit("visibilitychange");
    expect(updateSpy).toHaveBeenCalledTimes(1);

    // Online / offline transitions
    netTarget.emit("offline");
    expect(controller.getSnapshot().isOffline).toBe(true);
    netTarget.emit("online");
    expect(controller.getSnapshot().isOffline).toBe(false);

    // Update found -> installed -> updateAvailable
    registration.installing = installingWorker;
    regEmitter.emit("updatefound");
    installingWorker.state = "installed";
    registration.waiting = installingWorker;
    workerEmitter.emit("statechange");
    expect(controller.getSnapshot().updateAvailable).toBe(true);

    // Dismiss hides banner until another update arrives
    controller.dismissUpdate();
    expect(controller.getSnapshot().updateAvailable).toBe(false);

    // Apply update sends SKIP_WAITING and reloads on controllerchange
    controller.applyUpdate();
    expect(posted).toEqual([{ type: "SKIP_WAITING" }]);
    expect(reloadSpy).not.toHaveBeenCalled();

    swEmitter.emit("controllerchange");
    expect(reloadSpy).toHaveBeenCalledTimes(1);

    controller.destroy();
  });
});
