import { SyncHttpError } from "./sync.ts";

const DEFAULT_POLL_INTERVAL_MS = 45_000;
const DEFAULT_BACKOFF_SCHEDULE_MS = [2000, 4000, 8000, 16_000, 30_000] as const;

export function isOfflineBrowser(): boolean {
  const nav: unknown = Reflect.get(globalThis, "navigator");
  if (typeof nav !== "object" || nav === null) return false;
  return Reflect.get(nav, "onLine") === false;
}

export function isRetryableSyncError(error: unknown): boolean {
  if (error instanceof SyncHttpError) {
    return error.status >= 500 && error.status < 600;
  }
  return error instanceof TypeError || isOfflineBrowser();
}

function isDocumentVisible(): boolean {
  const doc: unknown = Reflect.get(globalThis, "document");
  if (typeof doc !== "object" || doc === null) return false;
  return Reflect.get(doc, "visibilityState") === "visible";
}

type SchedulerOptions = {
  pollIntervalMs?: number | undefined;
  backoffScheduleMs?: readonly number[] | undefined;
  isVisible?: (() => boolean) | undefined;
  canRun: () => boolean;
  isSyncing: () => boolean;
  trigger: () => void;
};

export class SyncScheduler {
  private pollTimer: ReturnType<typeof setInterval> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private retryAttempt = 0;
  private destroyed = false;
  private readonly options: SchedulerOptions;

  constructor(options: SchedulerOptions) {
    this.options = options;
  }

  isVisible(): boolean {
    return this.options.isVisible === undefined
      ? isDocumentVisible()
      : this.options.isVisible();
  }

  stopPoll(): void {
    if (this.pollTimer !== undefined) {
      globalThis.clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
  }

  stopRetry(): void {
    if (this.retryTimer !== undefined) {
      globalThis.clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
  }

  resetBackoff(): void {
    this.retryAttempt = 0;
    this.stopRetry();
  }

  updatePoll(): void {
    const shouldPoll =
      !this.destroyed && this.options.canRun() && this.isVisible();
    if (!shouldPoll) {
      this.stopPoll();
      return;
    }
    if (this.pollTimer !== undefined) return;
    const interval = this.options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.pollTimer = globalThis.setInterval(() => {
      if (
        this.destroyed ||
        !this.isVisible() ||
        !this.options.canRun() ||
        this.options.isSyncing() ||
        this.retryTimer !== undefined
      ) {
        return;
      }
      this.options.trigger();
    }, interval);
  }

  scheduleRetry(): void {
    if (this.destroyed || !this.options.canRun()) return;
    const schedule =
      this.options.backoffScheduleMs ?? DEFAULT_BACKOFF_SCHEDULE_MS;
    if (schedule.length === 0) return;
    const delay =
      schedule[Math.min(this.retryAttempt, schedule.length - 1)] ??
      DEFAULT_BACKOFF_SCHEDULE_MS[0];
    this.retryAttempt += 1;
    this.stopRetry();
    this.retryTimer = globalThis.setTimeout(() => {
      this.retryTimer = undefined;
      if (this.destroyed || !this.options.canRun()) return;
      this.options.trigger();
    }, delay);
  }

  destroy(): void {
    this.destroyed = true;
    this.stopPoll();
    this.resetBackoff();
  }
}

type WorkspaceBrowserHandlers = {
  onWorkspaceChanged: () => void;
  onLogoutStorageEvent: (key: string | null, newValue: string | null) => void;
  onOnline: () => void;
  onFocus: () => void;
  onVisibilityChange: () => void;
};

function attachWorkspaceBrowserEvents(handlers: WorkspaceBrowserHandlers): {
  channel: BroadcastChannel | undefined;
  cleanup: () => void;
} {
  const cleanups: (() => void)[] = [];
  let channel: BroadcastChannel | undefined;

  if (typeof window !== "undefined") {
    if (typeof BroadcastChannel !== "undefined") {
      channel = new BroadcastChannel("facet-workspace");
      channel.addEventListener("message", handlers.onWorkspaceChanged);
    }
    const onStorage = (event: Event) => {
      if (event instanceof StorageEvent) {
        handlers.onLogoutStorageEvent(event.key, event.newValue);
      }
    };
    globalThis.addEventListener("storage", onStorage);
    globalThis.addEventListener("online", handlers.onOnline);
    globalThis.addEventListener("focus", handlers.onFocus);
    cleanups.push(
      () => {
        globalThis.removeEventListener("storage", onStorage);
      },
      () => {
        globalThis.removeEventListener("online", handlers.onOnline);
      },
      () => {
        globalThis.removeEventListener("focus", handlers.onFocus);
      },
    );
  }

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", handlers.onVisibilityChange);
    cleanups.push(() => {
      document.removeEventListener(
        "visibilitychange",
        handlers.onVisibilityChange,
      );
    });
  }

  return {
    channel,
    cleanup: () => {
      channel?.close();
      for (const fn of cleanups) fn();
    },
  };
}

export function bindEngineBrowserEvents(input: {
  scheduler: SyncScheduler;
  isSyncing: () => boolean;
  isConnected: () => boolean;
  isLogoutMatch: (key: string | null, newValue: string | null) => boolean;
  onWorkspaceChanged: () => void;
  onLockWorkspace: () => void;
  onSync: () => void;
}): { channel: BroadcastChannel | undefined; cleanup: () => void } {
  return attachWorkspaceBrowserEvents({
    onWorkspaceChanged: input.onWorkspaceChanged,
    onLogoutStorageEvent: (key, newValue) => {
      if (input.isLogoutMatch(key, newValue)) input.onLockWorkspace();
    },
    onOnline: () => {
      input.scheduler.resetBackoff();
      input.onSync();
    },
    onFocus: () => {
      input.scheduler.resetBackoff();
      if (!input.isSyncing()) input.onSync();
    },
    onVisibilityChange: () => {
      input.scheduler.updatePoll();
      if (input.scheduler.isVisible() && input.isConnected()) {
        input.scheduler.resetBackoff();
        if (!input.isSyncing()) input.onSync();
      }
    },
  });
}
