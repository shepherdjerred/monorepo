import {
  attachFrictionListeners,
  type FrictionDocumentLike,
  type FrictionEnvironment,
  type FrictionWindowLike,
} from "./friction.ts";
import {
  type AnalyticsProperties,
  extractReferrerDomain,
  extractUtmParams,
} from "./shared.ts";
import type { StorageLike } from "./storage.ts";
import {
  createWebVitalsCollector,
  type PerformanceObserverConstructorLike,
} from "./web-vitals.ts";

export type BrowserLocationLike = {
  readonly href: string;
  readonly pathname: string;
  readonly hostname: string;
  readonly search: string;
};

export type BrowserHistoryLike = {
  pushState: (data: unknown, unused: string, url?: string | URL | null) => void;
  replaceState: (
    data: unknown,
    unused: string,
    url?: string | URL | null,
  ) => void;
};

export type BrowserDocumentLike = FrictionDocumentLike & {
  cookie: string;
  readonly title: string;
  readonly referrer: string;
  readonly visibilityState: string;
  readonly body: { readonly scrollHeight: number } | null;
  readonly documentElement: {
    readonly scrollHeight: number;
    readonly dataset: Record<string, string | undefined>;
    getAttribute: (name: string) => string | null;
  };
};

export type BrowserWindowLike = FrictionWindowLike & {
  readonly location: BrowserLocationLike;
  readonly history: BrowserHistoryLike;
  readonly scrollY: number;
  readonly innerHeight: number;
  readonly doNotTrack?: unknown;
  readonly localStorage?: StorageLike | undefined;
  readonly sessionStorage?: StorageLike | undefined;
  addEventListener: (
    type: string,
    listener: (event: Event) => void,
    options?: AddEventListenerOptions | boolean,
  ) => void;
  removeEventListener: (
    type: string,
    listener: (event: Event) => void,
    options?: EventListenerOptions | boolean,
  ) => void;
};

export type BrowserNavigatorLike = {
  readonly doNotTrack?: string | null | undefined;
  readonly globalPrivacyControl?: unknown;
  readonly sendBeacon?:
    | ((url: string | URL, data?: BodyInit | null) => boolean)
    | undefined;
};

export type ScrollDepthBucket = 25 | 50 | 75 | 100;

/** Maps a scroll percentage (0..100) into quartile buckets (25, 50, 75, 100). */
export function scrollDepthBucket(percent: number): ScrollDepthBucket {
  if (percent >= 95) {
    return 100;
  }
  if (percent >= 75) {
    return 75;
  }
  if (percent >= 50) {
    return 50;
  }
  return 25;
}

export function measureScrollPercent(
  win: BrowserWindowLike,
  doc: BrowserDocumentLike,
): number {
  const bodyHeight = doc.body === null ? 0 : doc.body.scrollHeight;
  const scrollHeight = Math.max(doc.documentElement.scrollHeight, bodyHeight);
  if (scrollHeight <= 0) {
    return 100;
  }
  const visibleBottom = win.scrollY + win.innerHeight;
  return Math.min(
    100,
    Math.max(0, Math.round((visibleBottom / scrollHeight) * 100)),
  );
}

export function buildPageviewProperties(
  win: BrowserWindowLike,
  doc: BrowserDocumentLike,
): AnalyticsProperties {
  const referrerDomain = extractReferrerDomain(
    doc.referrer,
    win.location.hostname,
  );
  const utm = extractUtmParams(win.location.search);
  return {
    $current_url: win.location.href,
    $pathname: win.location.pathname,
    $host: win.location.hostname,
    ...(doc.title.length > 0 ? { $title: doc.title } : {}),
    ...(referrerDomain === undefined
      ? {}
      : { $referrer_domain: referrerDomain }),
    ...utm,
  };
}

/**
 * Emits friction events with the page they happened on, without its query
 * string or hash.
 *
 * `$current_url` must accompany `$pathname`: ingest derives the host and stage
 * from it, and sites with private paths rewrite both from it in `beforeSend`.
 */
export function attachFrictionTracker(
  win: BrowserWindowLike,
  emitEvent: (eventName: string, props: AnalyticsProperties) => void,
  environment: FrictionEnvironment,
): () => void {
  return attachFrictionListeners(
    (eventName, element) => {
      const url = new URL(win.location.href);
      url.search = "";
      url.hash = "";
      emitEvent(eventName, {
        ...element,
        $current_url: url.href,
        $pathname: win.location.pathname,
      });
    },
    { ...environment, window: win },
  );
}

export function attachHistoryHooks(
  win: BrowserWindowLike,
  onRouteChange: () => void,
): () => void {
  const originalPushState = win.history.pushState;
  const originalReplaceState = win.history.replaceState;

  win.history.pushState = (
    data: unknown,
    unused: string,
    url?: string | URL | null,
  ) => {
    originalPushState.call(win.history, data, unused, url);
    onRouteChange();
  };
  win.history.replaceState = (
    data: unknown,
    unused: string,
    url?: string | URL | null,
  ) => {
    originalReplaceState.call(win.history, data, unused, url);
    onRouteChange();
  };
  win.addEventListener("popstate", onRouteChange);

  return () => {
    win.history.pushState = originalPushState;
    win.history.replaceState = originalReplaceState;
    win.removeEventListener("popstate", onRouteChange);
  };
}

export type LifecycleTrackerOptions = {
  readonly win: BrowserWindowLike;
  readonly doc: BrowserDocumentLike;
  readonly now: () => number;
  readonly capturePageleave: boolean;
  readonly captureWebVitals: boolean;
  readonly PerformanceObserver?: PerformanceObserverConstructorLike | undefined;
  readonly emitBeaconEvent: (
    eventName: string,
    props: AnalyticsProperties,
  ) => void;
  readonly flushPendingBeacon: () => void;
};

export function attachPageLifecycleTrackers(options: LifecycleTrackerOptions): {
  readonly resetForRouteChange: () => void;
  readonly teardown: () => void;
} {
  const { win, doc, now } = options;
  let visibleSince: number | null =
    doc.visibilityState === "hidden" ? null : now();
  let accumulatedDwellMs = 0;
  let maxScrollPct = measureScrollPercent(win, doc);
  let pageleaveSent = false;
  let webVitalsSent = false;

  const webVitals = options.captureWebVitals
    ? createWebVitalsCollector({
        PerformanceObserver: options.PerformanceObserver,
      })
    : undefined;

  function updateScroll(): void {
    const current = measureScrollPercent(win, doc);
    if (current > maxScrollPct) {
      maxScrollPct = current;
    }
  }

  function flushUnloadMetrics(): void {
    if (visibleSince !== null) {
      accumulatedDwellMs += Math.max(0, now() - visibleSince);
      visibleSince = null;
    }
    updateScroll();

    if (
      !webVitalsSent &&
      options.captureWebVitals &&
      webVitals?.hasValues() === true
    ) {
      webVitalsSent = true;
      options.emitBeaconEvent("$web_vitals", {
        ...webVitals.snapshot(),
        $current_url: win.location.href,
        $pathname: win.location.pathname,
      });
    }

    if (!pageleaveSent && options.capturePageleave) {
      pageleaveSent = true;
      options.emitBeaconEvent("$pageleave", {
        dwell_ms: Math.round(accumulatedDwellMs),
        max_scroll_pct: scrollDepthBucket(maxScrollPct),
        $current_url: win.location.href,
        $pathname: win.location.pathname,
      });
    }

    options.flushPendingBeacon();
  }

  const onVisibilityChange = (): void => {
    if (doc.visibilityState === "hidden") {
      flushUnloadMetrics();
    } else {
      visibleSince = now();
      accumulatedDwellMs = 0;
      pageleaveSent = false;
    }
  };

  if (options.capturePageleave || options.captureWebVitals) {
    doc.addEventListener("visibilitychange", onVisibilityChange);
    win.addEventListener("pagehide", flushUnloadMetrics);
  }
  if (options.capturePageleave) {
    win.addEventListener("scroll", updateScroll, { passive: true });
  }

  return {
    resetForRouteChange: () => {
      accumulatedDwellMs = 0;
      visibleSince = doc.visibilityState === "hidden" ? null : now();
      maxScrollPct = measureScrollPercent(win, doc);
      pageleaveSent = false;
    },
    teardown: () => {
      if (options.capturePageleave || options.captureWebVitals) {
        doc.removeEventListener("visibilitychange", onVisibilityChange);
        win.removeEventListener("pagehide", flushUnloadMetrics);
      }
      if (options.capturePageleave) {
        win.removeEventListener("scroll", updateScroll);
      }
      webVitals?.disconnect();
    },
  };
}
