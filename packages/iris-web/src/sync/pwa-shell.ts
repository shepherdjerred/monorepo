import { useSyncExternalStore } from "react";
import { isIrisApp } from "#src/sync/ios-bridge.ts";

export type PwaShellSnapshot = {
  readonly updateAvailable: boolean;
  readonly isOffline: boolean;
  readonly isStandalonePwa: boolean;
  readonly swRegistered: boolean;
};
type Ev<E extends string> = {
  readonly addEventListener: (t: E, fn: () => void) => void;
  readonly removeEventListener: (t: E, fn: () => void) => void;
};
type SwWorker = Ev<"statechange"> & {
  readonly state: string;
  readonly postMessage: (m: unknown) => void;
};
type SwReg = Ev<"updatefound"> & {
  readonly waiting: SwWorker | null;
  readonly installing: SwWorker | null;
  readonly update?: (() => Promise<unknown>) | undefined;
};
type SwContainer = Ev<"controllerchange"> & {
  readonly controller: unknown;
  readonly register: (u: string, o?: RegistrationOptions) => Promise<SwReg>;
};
export type PwaShellControllerDeps = {
  readonly serviceWorker?: SwContainer | null;
  readonly networkTarget?: Ev<"online" | "offline"> | null;
  readonly visibilityTarget?: Ev<"visibilitychange"> | null;
  readonly isVisible?: () => boolean;
  readonly isOnline?: () => boolean;
  readonly isStandalone?: () => boolean;
  readonly reload?: () => void;
  readonly swUrl?: string;
};

export const detectStandalonePwa = (): boolean =>
  (typeof globalThis.matchMedia === "function" &&
    globalThis.matchMedia("(display-mode: standalone)").matches) ||
  (typeof navigator !== "undefined" &&
    Reflect.get(navigator, "standalone") === true);

export function syncAppBadge(count: number): void {
  if (typeof navigator === "undefined") return;
  const fn: unknown = Reflect.get(
    navigator,
    count > 0 ? "setAppBadge" : "clearAppBadge",
  );
  if (typeof fn !== "function") return;
  try {
    const out: unknown = Reflect.apply(fn, navigator, count > 0 ? [count] : []);
    void Promise.resolve(out).catch(() => {
      /* ignore */
    });
  } catch {
    /* ignore */
  }
}

export function decodeBase64UrlToUint8Array(
  base64Url: string,
): Uint8Array<ArrayBuffer> {
  const std = base64Url.replaceAll("-", "+").replaceAll("_", "/");
  const raw = atob(`${std}${"=".repeat((4 - (std.length % 4)) % 4)}`);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.codePointAt(i) ?? 0;
  return bytes;
}

export function encodePushKey(buf: ArrayBuffer | null): string {
  if (buf === null) return "";
  const raw = btoa(String.fromCodePoint(...new Uint8Array(buf)));
  return raw.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

export const isWebPushSupported = (): boolean =>
  typeof navigator !== "undefined" &&
  "serviceWorker" in navigator &&
  "PushManager" in globalThis &&
  "Notification" in globalThis;

async function getPushSub(): Promise<PushSubscription | null> {
  if (!isWebPushSupported()) return null;
  if (Notification.permission !== "granted") return null;
  try {
    const reg = await navigator.serviceWorker.getRegistration("/");
    if (reg === undefined) return null;
    return await Promise.race([
      reg.pushManager.getSubscription(),
      new Promise<null>((resolve) => {
        setTimeout(() => {
          resolve(null);
        }, 2500);
      }),
    ]);
  } catch {
    return null;
  }
}

export async function subscribeToWebPush(vapidPublicKey: string) {
  if (!isWebPushSupported()) throw new Error("Web Push is not supported.");
  if ((await navigator.serviceWorker.getRegistration("/")) === undefined) {
    await navigator.serviceWorker.register("/iris-sw.js", { scope: "/" });
  }
  const reg = await navigator.serviceWorker.ready;
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: decodeBase64UrlToUint8Array(vapidPublicKey),
    }));
  const p256dh = encodePushKey(sub.getKey("p256dh"));
  const auth = encodePushKey(sub.getKey("auth"));
  if (p256dh === "" || auth === "") throw new Error("Incomplete push keys.");
  return { endpoint: sub.endpoint, keys: { p256dh, auth } };
}

export async function getCurrentWebPushEndpoint(): Promise<string | null> {
  const sub = await getPushSub();
  return sub?.endpoint ?? null;
}

export async function unsubscribeFromWebPush(): Promise<string | null> {
  const sub = await getPushSub();
  if (sub === null) return null;
  await sub.unsubscribe();
  return sub.endpoint;
}

export function createPwaShellController(deps: PwaShellControllerDeps = {}) {
  const browserSw =
    typeof navigator !== "undefined" && "serviceWorker" in navigator
      ? navigator.serviceWorker
      : null;
  const sw = deps.serviceWorker === undefined ? browserSw : deps.serviceWorker;
  const net =
    deps.networkTarget === undefined ? globalThis : deps.networkTarget;
  const vis =
    deps.visibilityTarget === undefined
      ? typeof document === "undefined"
        ? null
        : document
      : deps.visibilityTarget;
  const isVisible =
    deps.isVisible ??
    (() =>
      typeof document === "undefined" ||
      document.visibilityState === "visible");
  const reload =
    deps.reload ??
    (() => {
      globalThis.location.reload();
    });
  let snap: PwaShellSnapshot = {
    updateAvailable: false,
    isOffline: !(
      deps.isOnline?.() ??
      (typeof navigator === "undefined" ? true : navigator.onLine)
    ),
    isStandalonePwa: (deps.isStandalone ?? detectStandalonePwa)(),
    swRegistered: false,
  };
  let reg: SwReg | null = null;
  let waiting: SwWorker | null = null;
  let reloadArmed = false;
  let started = false;
  let destroyed = false;
  const isDestroyed = () => destroyed;
  const listeners = new Set<() => void>();
  const cleanups: (() => void)[] = [];
  const set = (key: keyof PwaShellSnapshot, value: boolean) => {
    if (snap[key] === value) return;
    snap = { ...snap, [key]: value };
    for (const fn of listeners) fn();
  };
  const setTo = (key: keyof PwaShellSnapshot, value: boolean) => () => {
    set(key, value);
  };
  const on = <E extends string>(t: Ev<E>, e: E, fn: () => void) => {
    t.addEventListener(e, fn);
    cleanups.push(() => {
      t.removeEventListener(e, fn);
    });
  };
  const onControllerChange = () => {
    if (!reloadArmed) return;
    reloadArmed = false;
    reload();
  };
  const watchInstalling = (
    r: SwReg,
    c: SwContainer,
    hadControllerAtBoot: boolean,
  ) => {
    const w = r.installing;
    if (w === null || !hadControllerAtBoot) return;
    on(w, "statechange", () => {
      if (w.state === "installed" && c.controller !== null) {
        waiting = r.waiting ?? w;
        set("updateAvailable", true);
      }
    });
  };
  return {
    getSnapshot: () => snap,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    register: async () => {
      if (started || isDestroyed()) return;
      started = true;
      if (net !== null) {
        on(net, "online", setTo("isOffline", false));
        on(net, "offline", setTo("isOffline", true));
      }
      if (sw === null) return;
      const hadControllerAtBoot = sw.controller !== null;
      on(sw, "controllerchange", onControllerChange);
      try {
        const r = await sw.register(deps.swUrl ?? "/iris-sw.js", {
          scope: "/",
        });
        if (isDestroyed()) return;
        reg = r;
        set("swRegistered", true);
        if (hadControllerAtBoot && r.waiting !== null) {
          waiting = r.waiting;
          set("updateAvailable", true);
        }
        on(r, "updatefound", () => {
          watchInstalling(r, sw, hadControllerAtBoot);
        });
        if (vis !== null) {
          on(vis, "visibilitychange", () => {
            if (!isVisible() || reg?.update === undefined) return;
            void Promise.resolve(reg.update()).catch(() => {
              /* ignore offline update check */
            });
          });
        }
      } catch {
        /* SW unavailable */
      }
    },
    applyUpdate: () => {
      const target = waiting ?? reg?.waiting ?? null;
      if (target === null) {
        set("updateAvailable", false);
        return;
      }
      reloadArmed = true;
      target.postMessage({ type: "SKIP_WAITING" });
    },
    dismissUpdate: setTo("updateAvailable", false),
    destroy: () => {
      destroyed = true;
      for (const cleanup of cleanups) cleanup();
      cleanups.length = 0;
      listeners.clear();
    },
  };
}

export const pwaShell = createPwaShellController(
  isIrisApp() ? { serviceWorker: null } : {},
);
export const registerPwaShell = (): Promise<void> => pwaShell.register();
export const usePwaShellSnapshot = (): PwaShellSnapshot =>
  useSyncExternalStore(
    pwaShell.subscribe,
    pwaShell.getSnapshot,
    pwaShell.getSnapshot,
  );
