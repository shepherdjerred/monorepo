import { createAnalyticsBrowserClient } from "@shepherdjerred/analytics-client/browser";
import type { CaptureOptions } from "@shepherdjerred/analytics-client/shared";
import { z } from "zod";
import {
  ANALYTICS_EVENT_NAMES,
  type AnalyticsProps,
  type ScoutAnalyticsEvent,
} from "#src/lib/analytics-events.ts";
import { normalizePath } from "#src/lib/analytics-path.ts";
import {
  attachEntryAttributionProperties,
  captureEntryAttribution,
  clearEntryAttribution,
  clearPreLoginAnonDistinctId,
  readPreLoginIdentityBootstrap,
  savePreLoginAnonDistinctId,
} from "#src/lib/entry-attribution.ts";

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
const OptionalEnvSchema = z.object({
  VITE_ANALYTICS_PROJECT_TOKEN: z.string().optional(),
  VITE_ANALYTICS_INGEST_HOST: z.string().optional(),
  VITE_ANALYTICS_SITE_KEY: z.string().optional(),
  VITE_ANALYTICS_SITE_DOMAIN: z.string().optional(),
  VITE_ANALYTICS_CAPTURE_FRICTION: z.string().optional(),
});
const RequiredEnvSchema = z.object({
  VITE_ANALYTICS_PROJECT_TOKEN: z.string().regex(/^sjw_[A-Za-z0-9]+$/),
  VITE_ANALYTICS_INGEST_HOST: z.literal("https://t.sjer.red"),
  VITE_ANALYTICS_SITE_KEY: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  VITE_ANALYTICS_SITE_DOMAIN: z.string().min(1),
  VITE_ANALYTICS_CAPTURE_FRICTION: z.enum(["true", "false"]),
});

export type AnalyticsConfig = {
  projectToken: string;
  ingestHost: "https://t.sjer.red";
  siteKey: string;
  siteDomain: string;
  captureFriction: boolean;
};

function readConfig(): AnalyticsConfig | undefined {
  const optional = OptionalEnvSchema.parse(import.meta.env);
  if (Object.values(optional).every((value) => value === undefined)) {
    return undefined;
  }
  const env = RequiredEnvSchema.parse(optional);
  return {
    projectToken: env.VITE_ANALYTICS_PROJECT_TOKEN,
    ingestHost: env.VITE_ANALYTICS_INGEST_HOST,
    siteKey: env.VITE_ANALYTICS_SITE_KEY,
    siteDomain: env.VITE_ANALYTICS_SITE_DOMAIN,
    captureFriction: env.VITE_ANALYTICS_CAPTURE_FRICTION === "true",
  };
}

const BASENAME = "/app";

type AnalyticsEventProperties = Record<string, string | number | boolean>;
type CaptureEvent = (
  event: string,
  properties?: AnalyticsEventProperties,
  options?: CaptureOptions,
) => void;

/**
 * The analytics client surface this module uses, injected as one object so
 * identity calls are as testable as captures — see `setAnalyticsForTesting`.
 */
type AnalyticsClient = {
  capture: CaptureEvent;
  identify: (distinctId: string) => void;
  reset: () => void;
  /** Whether the client currently holds an identified (not anonymous) person. */
  isIdentified: () => boolean;
  /** The distinct id the client currently holds, identified or anonymous. */
  getDistinctId: () => string;
  /** The current sliding session id, if initialized. */
  getSessionId?: () => string;
  /** Lift the opt-out the client is initialised with. */
  optInCapturing: () => void;
  /** Close the gate, overriding any opt-in. */
  optOutCapturing: () => void;
  register: (properties: AnalyticsEventProperties) => void;
  registerForSession: (properties: AnalyticsEventProperties) => void;
  unregisterForSession: (property: string) => void;
};

/** Super property carrying the active Discord guild. */
const GUILD_PROPERTY = "guild_id";

// Deliberately no module-level "who is identified" variable. The client's own
// persisted state is the single source of truth, because it is the only one
// that survives a full-page navigation — the OAuth round trip, a hard reload,
// a restored tab. A module variable is always empty on the next page load
// while storage still holds the previous person, and every identity bug in
// this file has been some version of those two disagreeing.
let config = readConfig();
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
    // Privacy-safe UX friction signals ($rageclick, $dead_click) emit only
    // `{ tag, role?, track_id? }` and never read DOM text or attributes.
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
  captureEntryAttribution();
  const bootstrap = readPreLoginIdentityBootstrap();
  const browserClient = createAnalyticsBrowserClient({
    siteKey: activeConfig.siteKey,
    writeToken: activeConfig.projectToken,
    ingestHost: activeConfig.ingestHost,
    allowedHosts: [activeConfig.siteDomain],
    ...(bootstrap === undefined ? {} : { bootstrap }),
    initialProperties: {
      site_key: activeConfig.siteKey,
      site_hostname: activeConfig.siteDomain,
    },
    ...analyticsPrivacySettings(activeConfig),
    beforeSend(event) {
      const currentUrl: unknown = event.properties["$current_url"];
      if (typeof currentUrl === "string") {
        const location = normalizedEventLocation(activeConfig, currentUrl);
        event.properties["$current_url"] = location.url;
        event.properties["$pathname"] = location.pathname;
      }
      attachEntryAttributionProperties(event.properties);
      return event;
    },
  });
  client = {
    capture: (event, properties, options) => {
      browserClient.capture(event, properties, options);
    },
    identify: (distinctId) => {
      browserClient.identify(distinctId);
    },
    reset: () => {
      browserClient.reset();
    },
    isIdentified: () => browserClient.isIdentified(),
    getDistinctId: () => browserClient.getDistinctId(),
    getSessionId: () => browserClient.getSessionId(),
    optInCapturing: () => {
      browserClient.optInCapturing();
    },
    optOutCapturing: () => {
      browserClient.optOutCapturing();
    },
    register: (properties) => {
      browserClient.register(properties);
    },
    registerForSession: (properties) => {
      browserClient.registerForSession(properties);
    },
    unregisterForSession: (property) => {
      browserClient.unregisterForSession(property);
    },
  };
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

function pageUrl(siteDomain: string, normalizedPath: string): string {
  return `https://${siteDomain}${BASENAME}${normalizedPath}`;
}

function normalizedEventLocation(
  activeConfig: AnalyticsConfig,
  url: string,
): { url: string; pathname: string } {
  const parsed = new URL(url);
  const path = parsed.pathname.startsWith(BASENAME)
    ? parsed.pathname.slice(BASENAME.length) || "/"
    : parsed.pathname;
  const normalizedPath = normalizePath(path);
  return {
    url: pageUrl(activeConfig.siteDomain, normalizedPath),
    pathname: `${BASENAME}${normalizedPath}`,
  };
}

function currentEventUrl(): string | undefined {
  if (config === undefined || typeof document === "undefined") return undefined;
  const raw = globalThis.location.pathname;
  const path = raw.startsWith(BASENAME)
    ? raw.slice(BASENAME.length) || "/"
    : raw;
  return pageUrl(config.siteDomain, normalizePath(path));
}

function analyticsReady(): boolean {
  return config !== undefined && client !== undefined;
}

/** Report a templated SPA pageview. */
export function trackPageview(path: string): void {
  if (config === undefined || client === undefined) return;
  const normalizedPath = normalizePath(path);
  const properties: AnalyticsEventProperties = {
    $current_url: pageUrl(config.siteDomain, normalizedPath),
    $pathname: `${BASENAME}${normalizedPath}`,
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
  const url = currentEventUrl();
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
    captureEntryAttribution();
    if (client !== undefined && !client.isIdentified()) {
      savePreLoginAnonDistinctId(client.getDistinctId());
    }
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

const MutationMetaSchema = z.object({
  analyticsEvent: z.string().optional(),
});
const ResultKindSchema = z.object({ kind: z.string() });
const AddedFailedSchema = z.object({ added: z.number(), failed: z.number() });

/** Track a known React Query mutation result with a bounded outcome property. */
export function trackMutationMeta(
  meta: unknown,
  outcome: "success" | "error",
  data?: unknown,
): void {
  const parsed = MutationMetaSchema.safeParse(meta);
  if (!parsed.success) return;
  const event = parsed.data.analyticsEvent;
  if (event === undefined || !ANALYTICS_EVENT_NAMES.has(event)) return;
  if (outcome === "success") {
    const bulkResult = AddedFailedSchema.safeParse(data);
    if (bulkResult.success) {
      const result = bulkResult.data;
      emit(event, {
        outcome:
          result.failed === 0
            ? "success"
            : result.added === 0
              ? "error"
              : "partial",
      });
      return;
    }
    const result = ResultKindSchema.safeParse(data);
    if (result.success) {
      emit(event, { kind: result.data.kind });
      return;
    }
  }
  emit(event, { outcome });
}
