import type {
  AnalyticsBeforeSendEvent,
  AnalyticsSiteInitOptions,
} from "@shepherdjerred/analytics-client/shared";
import { ANALYTICS_SITE } from "@shepherdjerred/streambot/web/shared/analytics-site.ts";
import { sanitizeRecord } from "./privacy.ts";

/** Strip every query, fragment and concrete path from what analytics records automatically. */
export function sanitizeCapture(
  result: AnalyticsBeforeSendEvent | null,
  siteOrigin: string,
): AnalyticsBeforeSendEvent | null {
  if (result === null) return null;
  return {
    ...result,
    properties: sanitizeRecord(result.properties, siteOrigin),
  };
}

/**
 * First-party browser analytics configuration for the Streambot web remote.
 *
 * Friction detection (`captureFriction`) is explicitly off because Streambot sends only its
 * closed-vocabulary explicit events (`events.ts`), hand-captured route-pattern page views,
 * pageleave dwell/scroll metrics, and Core Web Vitals. `beforeSend` rewrites every URL, absolute
 * or relative, to a route pattern and strips titles and element text.
 */
export function analyticsConfig(
  analyticsId: string,
  siteOrigin: string,
): AnalyticsSiteInitOptions {
  return {
    siteKey: ANALYTICS_SITE.siteKey,
    writeToken: ANALYTICS_SITE.projectToken,
    ingestHost: ANALYTICS_SITE.ingestHost,
    allowedHosts: [ANALYTICS_SITE.hostname],
    bootstrap: { distinctId: analyticsId, isIdentified: true },
    // Page views are captured by hand with the route pattern; see `pageViewEvent`.
    capturePageview: false,
    capturePageleave: true,
    captureWebVitals: true,
    captureFriction: false,
    respectDnt: true,
    respectGpc: true,
    initialProperties: {
      site_key: ANALYTICS_SITE.siteKey,
      site_hostname: ANALYTICS_SITE.hostname,
    },
    beforeSend: (result) => sanitizeCapture(result, siteOrigin),
  };
}
