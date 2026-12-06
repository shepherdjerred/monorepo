import {
  attachHistoryHooks,
  attachPageLifecycleTrackers,
  type BrowserDocumentLike,
  type BrowserNavigatorLike,
  type BrowserWindowLike,
  buildPageviewProperties,
} from "./browser-lifecycle.ts";
import { createBrowserBatchTransport } from "./browser-transport.ts";
import {
  attachFrictionListeners,
  type FrictionElementLike,
} from "./friction.ts";
import {
  type AnalyticsProperties,
  type AnalyticsSiteInitOptions,
  type CaptureOptions,
  type FetchLike,
  generateUuid,
  isAllowedHostname,
  isTrackingBlocked,
  normalizeIngestEndpoint,
} from "./shared.ts";
import { createIdentityStore, type StorageLike } from "./storage.ts";
import type { PerformanceObserverConstructorLike } from "./web-vitals.ts";

export type BrowserRuntimeEnv = {
  readonly window?: BrowserWindowLike | undefined;
  readonly document?: BrowserDocumentLike | undefined;
  readonly navigator?: BrowserNavigatorLike | undefined;
  readonly fetch?: FetchLike | undefined;
  readonly localStorage?: StorageLike | undefined;
  readonly sessionStorage?: StorageLike | undefined;
  readonly now?: (() => number) | undefined;
  readonly observeMutations?:
    | ((onMutation: () => void) => () => void)
    | undefined;
  readonly PerformanceObserver?: PerformanceObserverConstructorLike | undefined;
  readonly resolveTarget?:
    | ((target: EventTarget | null) => FrictionElementLike | null)
    | undefined;
};

export type BrowserClientOptions = AnalyticsSiteInitOptions & {
  readonly env?: BrowserRuntimeEnv | undefined;
};

export type AnalyticsBrowserClient = {
  capture: (
    event: string,
    properties?: AnalyticsProperties,
    options?: CaptureOptions,
  ) => void;
  identify: (distinctId: string) => void;
  reset: () => void;
  isIdentified: () => boolean;
  getDistinctId: () => string;
  getSessionId: () => string;
  optInCapturing: () => void;
  optOutCapturing: () => void;
  register: (properties: AnalyticsProperties) => void;
  registerForSession: (properties: AnalyticsProperties) => void;
  unregisterForSession: (key: string) => void;
  flush: () => Promise<void>;
  destroy: () => void;
};

const DEFAULT_FLUSH_AT = 20;
const DEFAULT_FLUSH_INTERVAL_MS = 5000;

function createNoopBrowserClient(): AnalyticsBrowserClient {
  let distinctId = "";
  let identified = false;
  let sessionId = "";
  return {
    capture: () => {
      // Blocked or non-browser environment.
    },
    identify: (nextId: string) => {
      distinctId = nextId;
      identified = nextId.length > 0;
    },
    reset: () => {
      distinctId = "";
      identified = false;
      sessionId = "";
    },
    isIdentified: () => identified,
    getDistinctId: () => distinctId,
    getSessionId: () => sessionId,
    optInCapturing: () => {
      // No-op.
    },
    optOutCapturing: () => {
      // No-op.
    },
    register: () => {
      // No-op.
    },
    registerForSession: () => {
      // No-op.
    },
    unregisterForSession: () => {
      // No-op.
    },
    flush: async () => {
      await Promise.resolve();
    },
    destroy: () => {
      // No-op.
    },
  };
}

function readStorageSafe(
  target: BrowserWindowLike,
  key: "localStorage" | "sessionStorage",
): StorageLike | undefined {
  try {
    return target[key];
  } catch {
    return undefined;
  }
}

function getGlobalWindow(): BrowserWindowLike | undefined {
  return "window" in globalThis ? globalThis.window : undefined;
}

function resolveGlobals(env?: BrowserRuntimeEnv):
  | {
      readonly win: BrowserWindowLike;
      readonly doc: BrowserDocumentLike;
      readonly nav: BrowserNavigatorLike;
    }
  | undefined {
  const win: BrowserWindowLike | undefined = env?.window ?? getGlobalWindow();
  const doc: BrowserDocumentLike | undefined =
    env?.document ?? (typeof document === "undefined" ? undefined : document);
  const nav: BrowserNavigatorLike | undefined =
    env?.navigator ??
    (typeof navigator === "undefined" ? undefined : navigator);
  return win === undefined || doc === undefined || nav === undefined
    ? undefined
    : { win, doc, nav };
}

function isBrowserAllowed(
  win: BrowserWindowLike,
  nav: BrowserNavigatorLike,
  options: BrowserClientOptions,
): boolean {
  const blocked = isTrackingBlocked(
    {
      doNotTrack: nav.doNotTrack,
      windowDoNotTrack: Reflect.get(win, "doNotTrack"),
      globalPrivacyControl: Reflect.get(nav, "globalPrivacyControl"),
    },
    { respectDnt: options.respectDnt, respectGpc: options.respectGpc },
  );
  return (
    !blocked && isAllowedHostname(win.location.hostname, options.allowedHosts)
  );
}

function removeProperty(
  source: AnalyticsProperties,
  keyToRemove: string,
): AnalyticsProperties {
  const next: AnalyticsProperties = {};
  for (const [propKey, propValue] of Object.entries(source)) {
    if (propKey !== keyToRemove) {
      next[propKey] = propValue;
    }
  }
  return next;
}

function createClientTransport(
  nav: BrowserNavigatorLike,
  now: () => number,
  options: BrowserClientOptions,
) {
  return createBrowserBatchTransport({
    endpoint: normalizeIngestEndpoint(options.ingestHost),
    siteKey: options.siteKey,
    writeToken: options.writeToken,
    flushAt: Math.max(1, options.flushAt ?? DEFAULT_FLUSH_AT),
    flushIntervalMs: Math.max(
      100,
      options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS,
    ),
    fetch: options.env?.fetch ?? globalThis.fetch.bind(globalThis),
    sendBeacon:
      typeof nav.sendBeacon === "function"
        ? nav.sendBeacon.bind(nav)
        : undefined,
    now,
    onError: options.onError,
  });
}

function createClientStore(
  win: BrowserWindowLike,
  doc: BrowserDocumentLike,
  now: () => number,
  options: BrowserClientOptions,
) {
  return createIdentityStore(
    {
      readCookie: () => doc.cookie,
      writeCookie: (cookieString: string) => {
        doc.cookie = cookieString;
      },
      localStorage:
        options.env?.localStorage ?? readStorageSafe(win, "localStorage"),
      sessionStorage:
        options.env?.sessionStorage ?? readStorageSafe(win, "sessionStorage"),
      now,
    },
    {
      sessionTimeoutMs: options.sessionTimeoutMs,
      bootstrap: options.bootstrap,
    },
  );
}

/**
 * Creates a first-party browser analytics client with privacy gating,
 * cookie/localStorage persistence, sliding session IDs, automatic pageviews,
 * pageleave dwell/scroll metrics, Core Web Vitals, and privacy-safe friction
 * detection.
 */
export function createAnalyticsBrowserClient(
  options: BrowserClientOptions,
): AnalyticsBrowserClient {
  const globals = resolveGlobals(options.env);
  if (
    globals === undefined ||
    !isBrowserAllowed(globals.win, globals.nav, options)
  ) {
    return createNoopBrowserClient();
  }
  const { win, doc, nav } = globals;
  const now = options.env?.now ?? (() => Date.now());
  const optOutDefault = options.optOutByDefault === true;
  const capturePageviewMode = options.capturePageview ?? true;
  const store = createClientStore(win, doc, now, options);
  const transport = createClientTransport(nav, now, options);

  let optedOut = optOutDefault;
  let pendingIdentify: { anonDistinctId: string | undefined } | undefined;
  let destroyed = false;
  let superProperties: AnalyticsProperties = {
    site_key: options.siteKey,
    ...options.initialProperties,
  };
  let sessionProperties: AnalyticsProperties = store.readSessionProperties();

  function enqueueEvent(
    eventName: string,
    eventProperties?: AnalyticsProperties,
    captureOptions?: CaptureOptions,
    anonDistinctId?: string,
  ): void {
    if (destroyed || optedOut) {
      return;
    }

    let finalEvent = eventName;
    let finalProperties: AnalyticsProperties = {
      ...superProperties,
      ...sessionProperties,
      ...eventProperties,
    };

    if (options.beforeSend !== undefined) {
      const transformed = options.beforeSend({
        event: finalEvent,
        properties: { ...finalProperties },
      });
      if (transformed === null || transformed === undefined) {
        return;
      }
      finalEvent = transformed.event;
      finalProperties = transformed.properties;
    }

    const instant =
      captureOptions?.sendInstantly === true ||
      captureOptions?.transport === "sendBeacon";

    transport.enqueue(
      {
        event: finalEvent,
        distinct_id: store.getDistinctId(),
        session_id: store.getSessionId(),
        ...(anonDistinctId === undefined
          ? {}
          : { anon_distinct_id: anonDistinctId }),
        timestamp: new Date(now()).toISOString(),
        insert_id: generateUuid(),
        properties: finalProperties,
      },
      { instant, transport: captureOptions?.transport },
    );
  }

  const teardownSteps: (() => void)[] = [];

  const lifecycle = attachPageLifecycleTrackers({
    win,
    doc,
    now,
    capturePageleave: options.capturePageleave ?? true,
    captureWebVitals: options.captureWebVitals ?? true,
    PerformanceObserver: options.env?.PerformanceObserver,
    emitBeaconEvent: (eventName, props) => {
      enqueueEvent(eventName, props, {
        sendInstantly: true,
        transport: "sendBeacon",
      });
    },
    flushPendingBeacon: () => {
      if (transport.size() > 0) {
        void transport.flush("sendBeacon");
      }
    },
  });
  teardownSteps.push(lifecycle.teardown);

  if (options.captureFriction ?? true) {
    teardownSteps.push(
      attachFrictionListeners(
        (eventName, props) => {
          enqueueEvent(eventName, props);
        },
        {
          document: doc,
          window: win,
          now,
          observeMutations: options.env?.observeMutations,
          resolveTarget: options.env?.resolveTarget,
        },
      ),
    );
  }

  let lastPageUrl = win.location.href;
  if (capturePageviewMode === "history_change") {
    teardownSteps.push(
      attachHistoryHooks(win, () => {
        const nextUrl = win.location.href;
        if (nextUrl === lastPageUrl) {
          return;
        }
        lastPageUrl = nextUrl;
        lifecycle.resetForRouteChange();
        enqueueEvent("$pageview", buildPageviewProperties(win, doc));
      }),
    );
  }

  if (capturePageviewMode !== false) {
    enqueueEvent("$pageview", buildPageviewProperties(win, doc));
  }

  return {
    capture: enqueueEvent,
    identify: (distinctId: string) => {
      if (destroyed || distinctId.length === 0) {
        return;
      }
      if (store.isIdentified()) {
        if (store.getDistinctId() === distinctId) {
          return;
        }
        store.resetSession();
        sessionProperties = {};
        store.setIdentity(distinctId, true);
        if (optedOut) {
          pendingIdentify = { anonDistinctId: undefined };
        } else {
          pendingIdentify = undefined;
          enqueueEvent("$identify");
        }
        return;
      }
      const anonId = store.getDistinctId();
      store.setIdentity(distinctId, true);
      if (optedOut) {
        pendingIdentify = { anonDistinctId: anonId };
      } else {
        pendingIdentify = undefined;
        enqueueEvent("$identify", undefined, undefined, anonId);
      }
    },
    reset: () => {
      if (destroyed) {
        return;
      }
      pendingIdentify = undefined;
      store.resetIdentity();
      sessionProperties = {};
      if (optOutDefault) {
        optedOut = true;
      }
    },
    isIdentified: () => store.isIdentified(),
    getDistinctId: () => store.getDistinctId(),
    getSessionId: () => store.getSessionId(),
    optInCapturing: () => {
      optedOut = false;
      if (pendingIdentify !== undefined) {
        const pending = pendingIdentify;
        pendingIdentify = undefined;
        enqueueEvent("$identify", undefined, undefined, pending.anonDistinctId);
      }
    },
    optOutCapturing: () => {
      optedOut = true;
      transport.clear();
    },
    register: (properties: AnalyticsProperties) => {
      superProperties = { ...superProperties, ...properties };
    },
    registerForSession: (properties: AnalyticsProperties) => {
      sessionProperties = { ...sessionProperties, ...properties };
      store.writeSessionProperties(sessionProperties);
    },
    unregisterForSession: (key: string) => {
      if (key in sessionProperties) {
        sessionProperties = removeProperty(sessionProperties, key);
        store.writeSessionProperties(sessionProperties);
      }
    },
    flush: () => transport.flush("fetch"),
    destroy: () => {
      if (destroyed) {
        return;
      }
      destroyed = true;
      transport.destroy();
      for (const teardown of teardownSteps) {
        teardown();
      }
      teardownSteps.length = 0;
    },
  };
}
