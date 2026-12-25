import type { BrowserRuntimeEnv } from "./browser.ts";
import type {
  BrowserDocumentLike,
  BrowserNavigatorLike,
  BrowserWindowLike,
} from "./browser-lifecycle.ts";
import type { FrictionElementLike } from "./friction.ts";
import type { CaptureBatchRequest, FetchLike } from "./shared.ts";
import type { StorageLike } from "./storage.ts";
import type { PerformanceObserverConstructorLike } from "./web-vitals.ts";

export function createMemoryStorage(): StorageLike {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

export type RecordedBeaconCall = {
  readonly url: string;
  readonly body: CaptureBatchRequest;
};

export type RecordedFetchCall = {
  readonly url: string;
  readonly keepalive: boolean | undefined;
  readonly body: CaptureBatchRequest;
};

export type FakeBrowserOptions = {
  readonly href?: string | undefined;
  readonly title?: string | undefined;
  readonly referrer?: string | undefined;
  readonly doNotTrack?: string | null | undefined;
  readonly windowDoNotTrack?: unknown;
  readonly globalPrivacyControl?: unknown;
  readonly dataset?: Record<string, string | undefined> | undefined;
  readonly scrollHeight?: number | undefined;
  readonly innerHeight?: number | undefined;
  readonly scrollY?: number | undefined;
  readonly sendBeaconResult?: boolean | undefined;
  readonly initialCookie?: string | undefined;
  readonly persistCookies?: boolean | undefined;
  readonly localStorage?: StorageLike | undefined;
  readonly sessionStorage?: StorageLike | undefined;
  readonly startTimeMs?: number | undefined;
};

type ObserverRegistration = {
  readonly type: string;
  readonly callback: (list: {
    getEntries: () => readonly PerformanceEntry[];
  }) => void;
};

function parseJsonBatch(text: string): CaptureBatchRequest {
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null) {
    throw new TypeError("Expected JSON object");
  }
  const siteKey: unknown = Reflect.get(parsed, "site_key");
  const token: unknown = Reflect.get(parsed, "token");
  const sentAt: unknown = Reflect.get(parsed, "sent_at");
  const batch: unknown = Reflect.get(parsed, "batch");
  if (
    typeof siteKey !== "string" ||
    typeof sentAt !== "string" ||
    !Array.isArray(batch)
  ) {
    throw new TypeError("Invalid CaptureBatchRequest payload");
  }
  return {
    site_key: siteKey,
    ...(typeof token === "string" ? { token } : {}),
    sent_at: sentAt,
    batch,
  };
}

export function buildDataset(
  attrs: Record<string, string>,
): Readonly<Record<string, string | undefined>> {
  const dataset: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (key.startsWith("data-")) {
      const camelKey = key
        .slice("data-".length)
        .replaceAll(/-([a-z])/gu, (_match, char: string) => char.toUpperCase());
      dataset[camelKey] = value;
    }
  }
  return dataset;
}

function parseCookies(raw = ""): Map<string, string> {
  const jar = new Map<string, string>();
  for (const part of raw.split(";")) {
    const [name, value] = part.trim().split("=");
    if (name !== undefined && value !== undefined) {
      jar.set(name, value);
    }
  }
  return jar;
}

function createClickDriver(
  docListeners: ReadonlyMap<string, ReadonlySet<(event: Event) => void>>,
) {
  const elements = new WeakMap<EventTarget, FrictionElementLike>();
  return {
    observeMutations: () => () => {
      // The fake page never changes, so every click on it goes unanswered.
    },
    resolveTarget: (target: EventTarget | null) =>
      target === null ? null : (elements.get(target) ?? null),
    click: (element: FrictionElementLike) => {
      const target = new EventTarget();
      elements.set(target, element);
      const event = new Event("click");
      Object.defineProperties(event, {
        target: { value: target },
        clientX: { value: 10 },
        clientY: { value: 10 },
      });
      for (const listener of docListeners.get("click") ?? []) {
        listener(event);
      }
    },
  };
}

export function createFakeBrowserEnv(options: FakeBrowserOptions = {}) {
  let currentUrl = new URL(options.href ?? "https://scout-for-lol.com/app/");
  let currentClock = options.startTimeMs ?? 1_700_000_000_000;
  let visibilityState = "visible";
  let currentScrollY = options.scrollY ?? 0;
  const scrollHeight = options.scrollHeight ?? 2000;
  const innerHeight = options.innerHeight ?? 500;
  const cookieJar = parseCookies(options.initialCookie);
  const cookieWrites: string[] = [];
  const persistCookies = options.persistCookies ?? true;

  const localStorage = options.localStorage ?? createMemoryStorage();
  const sessionStorage = options.sessionStorage ?? createMemoryStorage();
  const docListeners = new Map<string, Set<(event: Event) => void>>();
  const winListeners = new Map<string, Set<(event: Event) => void>>();
  const fetchCalls: RecordedFetchCall[] = [];
  const beaconCalls: RecordedBeaconCall[] = [];
  const rawBeaconTexts: Promise<void>[] = [];
  const perfObservers: ObserverRegistration[] = [];
  const clicks = createClickDriver(docListeners);

  class FakePerformanceObserver {
    private readonly cb: (list: {
      getEntries: () => readonly PerformanceEntry[];
    }) => void;
    constructor(
      cb: (list: { getEntries: () => readonly PerformanceEntry[] }) => void,
    ) {
      this.cb = cb;
    }
    observe(opts: Record<string, unknown>): void {
      const entryType = opts["type"];
      if (typeof entryType === "string") {
        perfObservers.push({ type: entryType, callback: this.cb });
      }
    }
    disconnect(): void {
      // Disconnected.
    }
  }

  const PerformanceObserverCtor: PerformanceObserverConstructorLike =
    FakePerformanceObserver;

  const dataset: Record<string, string | undefined> = {
    ...options.dataset,
  };

  const fakeDoc: BrowserDocumentLike = {
    get cookie(): string {
      return [...cookieJar.entries()]
        .map(([name, value]) => `${name}=${value}`)
        .join("; ");
    },
    set cookie(raw: string) {
      cookieWrites.push(raw);
      if (!persistCookies) {
        return;
      }
      const firstPart = raw.split(";")[0]?.trim() ?? "";
      const eqIndex = firstPart.indexOf("=");
      if (eqIndex > 0) {
        cookieJar.set(
          firstPart.slice(0, eqIndex),
          firstPart.slice(eqIndex + 1),
        );
      }
    },
    title: options.title ?? "Test Page",
    referrer: options.referrer ?? "",
    get visibilityState(): string {
      return visibilityState;
    },
    body: { scrollHeight },
    documentElement: {
      scrollHeight,
      dataset,
      getAttribute: (name: string) => {
        if (!name.startsWith("data-")) {
          return null;
        }
        const key = name
          .slice("data-".length)
          .replaceAll(/-([a-z])/gu, (_m, c: string) => c.toUpperCase());
        return dataset[key] ?? null;
      },
    },
    addEventListener(type, listener): void {
      const set = docListeners.get(type) ?? new Set<(event: Event) => void>();
      set.add(listener);
      docListeners.set(type, set);
    },
    removeEventListener(type, listener): void {
      docListeners.get(type)?.delete(listener);
    },
  };

  const basePushState = (
    _data: unknown,
    _unused: string,
    url?: string | URL | null,
  ): void => {
    if (url !== undefined && url !== null) {
      currentUrl = new URL(String(url), currentUrl.origin);
    }
  };

  const baseReplaceState = (
    _data: unknown,
    _unused: string,
    url?: string | URL | null,
  ): void => {
    if (url !== undefined && url !== null) {
      currentUrl = new URL(String(url), currentUrl.origin);
    }
  };

  const fakeWin: BrowserWindowLike = {
    location: {
      get href(): string {
        return currentUrl.href;
      },
      get pathname(): string {
        return currentUrl.pathname;
      },
      get hostname(): string {
        return currentUrl.hostname;
      },
      get search(): string {
        return currentUrl.search;
      },
    },
    history: {
      pushState: basePushState,
      replaceState: baseReplaceState,
    },
    get scrollY(): number {
      return currentScrollY;
    },
    innerHeight,
    doNotTrack: options.windowDoNotTrack,
    localStorage,
    sessionStorage,
    getSelection: () => ({ toString: () => "" }),
    addEventListener(type, listener): void {
      const set = winListeners.get(type) ?? new Set<(event: Event) => void>();
      set.add(listener);
      winListeners.set(type, set);
    },
    removeEventListener(type, listener): void {
      winListeners.get(type)?.delete(listener);
    },
  };

  const sendBeaconResult = options.sendBeaconResult ?? true;
  const fakeNav: BrowserNavigatorLike = {
    doNotTrack: options.doNotTrack ?? null,
    globalPrivacyControl: options.globalPrivacyControl,
    sendBeacon: (url, data) => {
      if (!sendBeaconResult) {
        return false;
      }
      if (data instanceof Blob) {
        const readPromise = (async () => {
          const text = await data.text();
          beaconCalls.push({
            url: String(url),
            body: parseJsonBatch(text),
          });
        })();
        rawBeaconTexts.push(readPromise);
      } else if (typeof data === "string") {
        beaconCalls.push({
          url: String(url),
          body: parseJsonBatch(data),
        });
      }
      return true;
    },
  };

  const mockFetch: FetchLike = (input, init) => {
    const raw = typeof init?.body === "string" ? init.body : "{}";
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    fetchCalls.push({
      url,
      keepalive: init?.keepalive,
      body: parseJsonBatch(raw),
    });
    return Promise.resolve(new Response(null, { status: 202 }));
  };

  const env: BrowserRuntimeEnv = {
    window: fakeWin,
    document: fakeDoc,
    navigator: fakeNav,
    fetch: mockFetch,
    localStorage,
    sessionStorage,
    now: () => currentClock,
    PerformanceObserver: PerformanceObserverCtor,
    observeMutations: clicks.observeMutations,
    resolveTarget: clicks.resolveTarget,
  };

  return {
    env,
    fakeWin,
    fakeDoc,
    localStorage,
    sessionStorage,
    cookieWrites,
    fetchCalls,
    beaconCalls,
    click: clicks.click,
    waitBeacons: async () => {
      await Promise.all(rawBeaconTexts);
    },
    advanceClock: (ms: number) => {
      currentClock += ms;
    },
    setScrollY: (scrollY: number) => {
      currentScrollY = scrollY;
      for (const listener of winListeners.get("scroll") ?? []) {
        listener(new Event("scroll"));
      }
    },
    setVisibility: (state: "visible" | "hidden") => {
      visibilityState = state;
      for (const listener of docListeners.get("visibilitychange") ?? []) {
        listener(new Event("visibilitychange"));
      }
    },
    triggerPageHide: () => {
      for (const listener of winListeners.get("pagehide") ?? []) {
        listener(new Event("pagehide"));
      }
    },
    navigatePopstate: (nextPath: string) => {
      currentUrl = new URL(nextPath, currentUrl.origin);
      for (const listener of winListeners.get("popstate") ?? []) {
        listener(new Event("popstate"));
      }
    },
    emitPerfEntries: (type: string, entries: readonly PerformanceEntry[]) => {
      for (const obs of perfObservers) {
        if (obs.type === type) {
          obs.callback({ getEntries: () => entries });
        }
      }
    },
    basePushState,
    baseReplaceState,
  };
}
