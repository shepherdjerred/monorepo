import type {
  AnalyticsBrowserClient,
  createAnalyticsBrowserClient,
} from "@shepherdjerred/analytics-client/browser";
import type { CaptureOptions } from "@shepherdjerred/analytics-client/shared";
import { z } from "zod";
import type { AnalyticsProps } from "#src/lib/analytics-events.ts";
import { normalizePath } from "#src/lib/analytics-path.ts";
import {
  attachEntryAttributionProperties,
  captureEntryAttribution,
} from "#src/lib/entry-attribution.ts";
import {
  readPreLoginIdentityBootstrap,
  savePreLoginAnonDistinctId,
} from "#src/lib/entry-attribution-storage.ts";

export const ANALYTICS_BASENAME = "/app";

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

const MutationMetaSchema = z.object({
  analyticsEvent: z.string().optional(),
});
const ResultKindSchema = z.object({ kind: z.string() });
const AddedFailedSchema = z.object({ added: z.number(), failed: z.number() });

export type AnalyticsEventProperties = Record<
  string,
  string | number | boolean
>;

type CaptureEvent = (
  event: string,
  properties?: AnalyticsEventProperties,
  options?: CaptureOptions,
) => void;

/**
 * The analytics client surface `analytics.ts` uses, injected as one object so
 * identity calls are as testable as captures — see `setAnalyticsForTesting`.
 */
export type AnalyticsClient = {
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

type BrowserAnalyticsConfig = {
  projectToken: string;
  ingestHost: "https://t.sjer.red";
  siteKey: string;
  siteDomain: string;
  captureFriction: boolean;
};

type AnalyticsPrivacySettings = {
  capturePageview: false;
  capturePageleave: true;
  captureWebVitals: true;
  captureFriction: boolean;
  respectDnt: true;
  respectGpc: true;
  optOutByDefault: true;
};

export function readAnalyticsConfig(): BrowserAnalyticsConfig | undefined {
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

export function analyticsPageUrl(
  siteDomain: string,
  normalizedPath: string,
): string {
  return `https://${siteDomain}${ANALYTICS_BASENAME}${normalizedPath}`;
}

function normalizedEventLocation(
  siteDomain: string,
  url: string,
): { url: string; pathname: string } {
  const parsed = new URL(url);
  const path = parsed.pathname.startsWith(ANALYTICS_BASENAME)
    ? parsed.pathname.slice(ANALYTICS_BASENAME.length) || "/"
    : parsed.pathname;
  const normalizedPath = normalizePath(path);
  return {
    url: analyticsPageUrl(siteDomain, normalizedPath),
    pathname: `${ANALYTICS_BASENAME}${normalizedPath}`,
  };
}

export function currentAnalyticsEventUrl(
  siteDomain: string | undefined,
): string | undefined {
  if (siteDomain === undefined || typeof document === "undefined") {
    return undefined;
  }
  const raw = globalThis.location.pathname;
  const path = raw.startsWith(ANALYTICS_BASENAME)
    ? raw.slice(ANALYTICS_BASENAME.length) || "/"
    : raw;
  return analyticsPageUrl(siteDomain, normalizePath(path));
}

export function buildBrowserAnalyticsClientOptions(
  activeConfig: BrowserAnalyticsConfig,
  privacySettings: AnalyticsPrivacySettings,
): Parameters<typeof createAnalyticsBrowserClient>[0] {
  captureEntryAttribution();
  const bootstrap = readPreLoginIdentityBootstrap();
  return {
    siteKey: activeConfig.siteKey,
    writeToken: activeConfig.projectToken,
    ingestHost: activeConfig.ingestHost,
    allowedHosts: [activeConfig.siteDomain],
    ...(bootstrap === undefined ? {} : { bootstrap }),
    initialProperties: {
      site_key: activeConfig.siteKey,
      site_hostname: activeConfig.siteDomain,
    },
    ...privacySettings,
    beforeSend(event) {
      const currentUrl: unknown = event.properties["$current_url"];
      if (typeof currentUrl === "string") {
        const location = normalizedEventLocation(
          activeConfig.siteDomain,
          currentUrl,
        );
        event.properties["$current_url"] = location.url;
        event.properties["$pathname"] = location.pathname;
      }
      attachEntryAttributionProperties(event.properties);
      return event;
    },
  };
}

export function wrapBrowserAnalyticsClient(
  browserClient: AnalyticsBrowserClient,
): AnalyticsClient {
  return {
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
}

export function prepareLoginClickAttribution(
  activeClient: AnalyticsClient | undefined,
): void {
  captureEntryAttribution();
  if (activeClient !== undefined && !activeClient.isIdentified()) {
    savePreLoginAnonDistinctId(activeClient.getDistinctId());
  }
}

export function parseMutationEventName(
  meta: unknown,
  allowedEvents: ReadonlySet<string>,
): string | undefined {
  const parsed = MutationMetaSchema.safeParse(meta);
  if (!parsed.success) return undefined;
  const event = parsed.data.analyticsEvent;
  return event !== undefined && allowedEvents.has(event) ? event : undefined;
}

export function resolveMutationOutcomeProps(
  outcome: "success" | "error",
  data: unknown,
): AnalyticsProps {
  if (outcome !== "success") {
    return { outcome };
  }
  const bulkResult = AddedFailedSchema.safeParse(data);
  if (bulkResult.success) {
    const result = bulkResult.data;
    return {
      outcome:
        result.failed === 0
          ? "success"
          : result.added === 0
            ? "error"
            : "partial",
    };
  }
  const result = ResultKindSchema.safeParse(data);
  if (result.success) {
    return { kind: result.data.kind };
  }
  return { outcome };
}
