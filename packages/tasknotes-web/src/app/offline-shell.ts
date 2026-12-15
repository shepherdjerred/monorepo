export type OfflineShellSnapshot = {
  updateAvailable: boolean;
};

type ServiceWorkerLike = {
  state: ServiceWorkerState;
  postMessage: (message: unknown) => void;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
};

type ServiceWorkerRegistrationLike = {
  waiting: ServiceWorkerLike | null;
  installing: ServiceWorkerLike | null;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
};

export type ServiceWorkerContainerLike = {
  controller: unknown;
  register: (
    scriptURL: string,
    options?: RegistrationOptions,
  ) => Promise<ServiceWorkerRegistrationLike>;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
};

type OfflineShellControllerOptions = {
  enabled?: boolean;
  container?: ServiceWorkerContainerLike | null;
  reload?: () => void;
};

export type OfflineShellController = {
  getSnapshot: () => OfflineShellSnapshot;
  subscribe: (listener: () => void) => () => void;
  register: () => Promise<boolean>;
  applyUpdate: () => void;
  dismissUpdate: () => void;
  destroy: () => void;
};

export function createOfflineShellController(
  options: OfflineShellControllerOptions = {},
): OfflineShellController {
  let snapshot: OfflineShellSnapshot = { updateAvailable: false };
  const listeners = new Set<() => void>();
  let registration: ServiceWorkerRegistrationLike | null = null;
  let waitingForController = false;
  let reloaded = false;
  let cleanups: (() => void)[] = [];

  function setUpdateAvailable(updateAvailable: boolean): void {
    if (snapshot.updateAvailable === updateAvailable) return;
    snapshot = { updateAvailable };
    for (const listener of listeners) listener();
  }

  function resolveContainer(): ServiceWorkerContainerLike | null {
    if (options.container !== undefined) return options.container;
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
      return null;
    }
    return navigator.serviceWorker;
  }

  function performReload(): void {
    if (reloaded) return;
    reloaded = true;
    if (options.reload === undefined) {
      globalThis.location.reload();
    } else {
      options.reload();
    }
  }

  function watchInstalling(
    worker: ServiceWorkerLike,
    container: ServiceWorkerContainerLike,
  ): void {
    const onStateChange = () => {
      if (worker.state === "installed" && container.controller !== null) {
        setUpdateAvailable(true);
      }
    };
    worker.addEventListener("statechange", onStateChange);
    cleanups.push(() => {
      worker.removeEventListener?.("statechange", onStateChange);
    });
  }

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async register(): Promise<boolean> {
      const enabled = options.enabled ?? import.meta.env.PROD;
      const container = resolveContainer();
      if (!enabled || container === null) return false;
      try {
        const reg = await container.register("/facet-sw.js", { scope: "/" });
        registration = reg;
        if (reg.waiting !== null && container.controller !== null) {
          setUpdateAvailable(true);
        }
        if (reg.installing !== null) {
          watchInstalling(reg.installing, container);
        }
        const onUpdateFound = () => {
          if (reg.installing !== null) {
            watchInstalling(reg.installing, container);
          }
        };
        const onControllerChange = () => {
          if (waitingForController) {
            performReload();
          }
        };
        reg.addEventListener("updatefound", onUpdateFound);
        container.addEventListener("controllerchange", onControllerChange);
        cleanups.push(
          () => {
            reg.removeEventListener?.("updatefound", onUpdateFound);
          },
          () => {
            container.removeEventListener?.(
              "controllerchange",
              onControllerChange,
            );
          },
        );
        return true;
      } catch {
        return false;
      }
    },
    applyUpdate(): void {
      const waiting = registration?.waiting ?? null;
      setUpdateAvailable(false);
      if (waiting !== null) {
        waitingForController = true;
        waiting.postMessage({ type: "SKIP_WAITING" });
        return;
      }
      performReload();
    },
    dismissUpdate(): void {
      setUpdateAvailable(false);
    },
    destroy(): void {
      for (const cleanup of cleanups) cleanup();
      cleanups = [];
      registration = null;
      waitingForController = false;
      reloaded = false;
    },
  };
}

export const offlineShell = createOfflineShellController();

export function registerOfflineShell(): Promise<boolean> {
  return offlineShell.register();
}
