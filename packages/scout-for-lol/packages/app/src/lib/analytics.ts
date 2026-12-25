import { createAnalyticsBrowserClient } from "@shepherdjerred/analytics-client/browser";
import {
  ANALYTICS_EVENT_NAMES,
  type AnalyticsProps,
  type ScoutAnalyticsEvent,
} from "#src/lib/analytics-events.ts";
import { normalizePath } from "#src/lib/analytics-path.ts";
import {
  ANALYTICS_BASENAME,
  analyticsPageUrl,
  buildBrowserAnalyticsClientOptions,
  currentAnalyticsEventUrl,
  parseMutationEventName,
  prepareLoginClickAttribution,
  readAnalyticsConfig,
  resolveMutationOutcomeProps,
  wrapBrowserAnalyticsClient,
  type AnalyticsClient,
  type AnalyticsEventProperties,
} from "#src/lib/analytics-browser-setup.ts";
import { clearEntryAttribution } from "#src/lib/entry-attribution.ts";
import { clearPreLoginAnonDistinctId } from "#src/lib/entry-attribution-storage.ts";

/**
 * Product analytics for the Scout SPA, backed by our first-party ingest service.
 *
 * The production and beta release builds inject a public project token and a
 * per-host site identity. Local builds omit every analytics variable, so the
 * adapter no-ops. Persistence uses first-party cookie + localStorage so a
 * visitor keeps one distinct id across reloads and the Discord OAuth redirect;
 * `identify` then binds that id to the signed-in user. Do Not Track and Global
 * Privacy Control are honoured, so opted-out browsers send nothing at all.
 */
export type AnalyticsConfig = {
  projectToken: string;
  ingestHost: "https://t.sjer.red";
  siteKey: string;
  siteDomain: string;
  captureFriction: boolean;
};

/** Super property carrying the active Discord guild. */
const GUILD_PROPERTY = "guild_id";

// Deliberately no module-level "who is identified" variable. The client's own
// persisted state is the single source of truth, because it is the only one
// that survives a full-page navigation — the OAuth round trip, a hard reload,
// a restored tab. A module variable is always empty on the next page load
// while storage still holds the previous person, and every identity bug in
// this file has been some version of those two disagreeing.
let config: AnalyticsConfig | undefined = readAnalyticsConfig();
let client: AnalyticsClient | undefined;
let initialized = false;

// The client starts opted out (see `initAnalytics`), so nothing — not friction
// listeners, not a pageview — leaves the browser until the gate below opens.
// This flag is our own record of whether the gate has opened, which
// `resetPersistedIdentity` needs because `reset()` restores the opted-out
// default.
let captureEnabled = false;

// The route whose analytics context has settled, or undefined when none has.
// Unset is the safe default: a route that carries extra context is not ready
// until it says so, so no first render can slip an event out ahead of it.
let resolvedContextRoute: string | undefined;
const contextListeners = new Set<() => void>();

/** Inject a deterministic client/config in unit tests without module mocking. */
export function setAnalyticsForTesting(
  testClient: AnalyticsClient | undefined,
  testConfig: AnalyticsConfig | undefined,
): void {
  client = testClient;
  config = testConfig;
  initialized = false;
  captureEnabled = false;
  resolvedContextRoute = undefined;
}

export function analyticsPrivacySettings(activeConfig: AnalyticsConfig): {
  capturePageview: false;
  capturePageleave: true;
  captureWebVitals: true;
  captureFriction: boolean;
  respectDnt: true;
  respectGpc: true;
  optOutByDefault: true;
} {
  return {
    // The SPA captures pageviews itself so every URL passes through
    // `normalizePath` before leaving the browser.
    capturePageview: false,
    capturePageleave: true,
    captureWebVitals: true,
    // UX friction signals ($rageclick, $dead_click) describe the element only
    // as `{ tag, role?, track_id? }`, never its text. They also carry the page,
    // which `beforeSend` masks like every other captured URL.
    captureFriction: activeConfig.captureFriction,
    respectDnt: true,
    respectGpc: true,
    optOutByDefault: true,
  };
}

/** Initialize the first-party analytics browser client with normalized URLs. */
export function initAnalytics(): void {
  if (initialized || config === undefined) return;
  if (typeof document === "undefined") return;
  initialized = true;
  const activeConfig = config;
  client = wrapBrowserAnalyticsClient(
    createAnalyticsBrowserClient(
      buildBrowserAnalyticsClientOptions(
        activeConfig,
        analyticsPrivacySettings(activeConfig),
      ),
    ),
  );
  // `registerForSession` survives a full-page navigation in the same tab.
  // React never gets to run the previous workspace's cleanup in that case, so
  // clear the old guild before any context-free route can reopen capture.
  client.unregisterForSession(GUILD_PROPERTY);
  client.optOutCapturing();
}

/**
 * Returns the active analytics session id for error-tracker correlation, or
 * `undefined` when analytics is disabled or blocked.
 */
export function getSessionId(): string | undefined {
  const sessionId = client?.getSessionId?.();
  return sessionId !== undefined && sessionId.length > 0
    ? sessionId
    : undefined;
}

/**
 * `reset()` returns the instance to its configured `optOutByDefault: true`
 * state. A reset after the gate has opened therefore stops capture permanently
 * unless re-opened. Every reset goes through here so re-opt-in is guaranteed.
 */
function resetPersistedIdentity(activeClient: AnalyticsClient): void {
  activeClient.reset();
  if (captureEnabled) activeClient.optInCapturing();
}

/**
 * Bind the session to the signed-in user, deciding entirely from persisted
 * identity state. Takes the server's opaque `analyticsUserId`, never a Discord
 * snowflake.
 */
export function identifyUser(analyticsUserId: string): void {
  const activeClient = client;
  if (activeClient === undefined) return;
  if (activeClient.isIdentified()) {
    if (activeClient.getDistinctId() === analyticsUserId) {
      clearPreLoginAnonDistinctId();
      return;
    }
    clearPreLoginAnonDistinctId();
    resetPersistedIdentity(activeClient);
  }
  activeClient.identify(analyticsUserId);
  clearPreLoginAnonDistinctId();
}

/**
 * Drop the identified person so a shared browser never merges two users.
 * Safe to call on every anonymous render: only resets when an identity is
 * attached, preserving anonymous visitors' durable distinct ids.
 */
export function resetIdentity(): void {
  const activeClient = client;
  if (activeClient?.isIdentified() === true) {
    clearPreLoginAnonDistinctId();
    clearEntryAttribution();
    resetPersistedIdentity(activeClient);
  }
}

/**
 * Reconcile analytics identity with what the server says about this visitor.
 * `sessionResolved` must be true **only** for a successful session response.
 */
export function syncAnalyticsIdentity(session: {
  sessionResolved: boolean;
  analyticsUserId: string | undefined;
}): void {
  if (!session.sessionResolved) return;
  if (session.analyticsUserId === undefined) {
    resetIdentity();
    return;
  }
  identifyUser(session.analyticsUserId);
}

/**
 * The part of a path whose analytics context must resolve before this route may
 * emit anything, or undefined when the route carries no context beyond identity.
 */
export function analyticsContextRoute(pathname: string): string | undefined {
  return (
    /^\/g\/[^/]+/.exec(pathname)?.[0] ??
    /^\/(?:halls|duels)\/[^/]+/.exec(pathname)?.[0] ??
    /^\/dares\b/.exec(pathname)?.[0] ??
    undefined
  );
}

/** Snapshot + subscription for `useSyncExternalStore` in the root layout. */
export function resolvedAnalyticsContextRoute(): string | undefined {
  return resolvedContextRoute;
}

export function subscribeAnalyticsContext(listener: () => void): () => void {
  contextListeners.add(listener);
  return () => {
    contextListeners.delete(listener);
  };
}

function notifyContextListeners(): void {
  for (const listener of contextListeners) listener();
}

/**
 * Attach the active guild to every subsequent event and mark this route's
 * context settled so the gate may open.
 */
export function resolveGuildContext(
  routeKey: string,
  guildId: string | undefined,
): void {
  if (client !== undefined) {
    if (guildId === undefined) client.unregisterForSession(GUILD_PROPERTY);
    else client.registerForSession({ [GUILD_PROPERTY]: guildId });
  }
  resolvedContextRoute = routeKey;
  notifyContextListeners();
}

/** Leaving the workspace: drop the property and the readiness it granted. */
export function clearGuildContext(): void {
  client?.unregisterForSession(GUILD_PROPERTY);
  resolvedContextRoute = undefined;
  notifyContextListeners();
}

/**
 * Open the gate analytics was initialised closed on. Callers must only reach
 * this once identity has been reconciled and the route's own context is
 * attached.
 */
export function startAnalyticsCapture(): void {
  if (client === undefined || captureEnabled) return;
  captureEnabled = true;
  client.optInCapturing();
}

/** Whether product analytics can currently accept events. */
export function analyticsCaptureEnabled(): boolean {
  return captureEnabled;
}

/** Close the gate while session or route context is unresolved. */
export function stopAnalyticsCapture(): void {
  if (client === undefined || !captureEnabled) return;
  captureEnabled = false;
  client.optOutCapturing();
}

function analyticsReady(): boolean {
  return config !== undefined && client !== undefined;
}

/** Report a templated SPA pageview. */
export function trackPageview(path: string): void {
  if (config === undefined || client === undefined) return;
  const normalizedPath = normalizePath(path);
  const properties: AnalyticsEventProperties = {
    $current_url: analyticsPageUrl(config.siteDomain, normalizedPath),
    $pathname: `${ANALYTICS_BASENAME}${normalizedPath}`,
    $host: config.siteDomain,
    site_key: config.siteKey,
    site_hostname: config.siteDomain,
  };
  if (typeof document === "object") properties["$title"] = document.title;
  client.capture("$pageview", properties);
}

function eventProperties(
  props?: AnalyticsProps,
): AnalyticsEventProperties | undefined {
  if (config === undefined) return undefined;
  const url = currentAnalyticsEventUrl(config.siteDomain);
  return {
    ...props,
    ...(url === undefined ? {} : { $current_url: url }),
    site_key: config.siteKey,
    site_hostname: config.siteDomain,
  };
}

function emit(event: string, props?: AnalyticsProps): void {
  if (client === undefined) return;
  const properties = eventProperties(props);
  if (properties === undefined) return;
  client.capture(event, properties);
}

/** Fire a product-analytics event without allowing analytics to break UX. */
export function track(
  event: ScoutAnalyticsEvent,
  props?: AnalyticsProps,
): void {
  emit(event, props);
}

type NavigationClick = {
  preventDefault: () => void;
  defaultPrevented: boolean;
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
};

function emitThenFlush(
  event: ScoutAnalyticsEvent,
  props: AnalyticsProps | undefined,
  onFlushed: () => void,
): void {
  const properties = eventProperties(props);
  if (client !== undefined && properties !== undefined) {
    client.capture(event, properties, {
      sendInstantly: true,
      transport: "sendBeacon",
    });
  }
  onFlushed();
}

export function trackOutboundClick(
  clickEvent: NavigationClick,
  event: ScoutAnalyticsEvent,
  href: string,
  props?: AnalyticsProps,
): void {
  if (event === "login_click") {
    prepareLoginClickAttribution(client);
  }
  if (
    !analyticsReady() ||
    clickEvent.defaultPrevented ||
    clickEvent.button !== 0 ||
    clickEvent.metaKey ||
    clickEvent.ctrlKey ||
    clickEvent.shiftKey ||
    clickEvent.altKey
  ) {
    emit(event, props);
    return;
  }
  clickEvent.preventDefault();
  emitThenFlush(event, props, () => {
    globalThis.location.href = href;
  });
}

/** Emit an event and wait for the unload-safe transport handoff. */
export function trackAndFlush(
  event: ScoutAnalyticsEvent,
  props?: AnalyticsProps,
): Promise<void> {
  return new Promise<void>((resolve) => {
    emitThenFlush(event, props, resolve);
  });
}

export function analyticsMeta(event: ScoutAnalyticsEvent): {
  analyticsEvent: ScoutAnalyticsEvent;
} {
  return { analyticsEvent: event };
}

/** Track a known React Query mutation result with a bounded outcome property. */
export function trackMutationMeta(
  meta: unknown,
  outcome: "success" | "error",
  data?: unknown,
): void {
  const event = parseMutationEventName(meta, ANALYTICS_EVENT_NAMES);
  if (event === undefined) return;
  emit(event, resolveMutationOutcomeProps(outcome, data));
}
