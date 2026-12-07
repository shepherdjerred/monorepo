import { AnalyticsClient } from "@shepherdjerred/ops-clients/analytics.ts";
import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import { PostHogClient } from "@shepherdjerred/ops-clients/posthog.ts";
import {
  buildPostHogFacet,
  POSTHOG_FUNNEL_EVENTS,
  recordPostHogFacetGauges,
} from "#activities/ops/facets/posthog-facet.ts";
import type { OpsCollection, OpsContext } from "#activities/ops/ops-types.ts";
import { mapAnalyticsFacet, mapPostHog } from "#activities/ops/product.ts";

export async function collectAnalytics(
  analytics: AnalyticsClient,
  context: OpsContext,
): Promise<OpsCollection> {
  const siteKeys = [
    ...new Set(
      context.services.services.flatMap((service) => service.analyticsSites),
    ),
  ];
  const facet = await analytics.opsFacet(
    siteKeys.length > 0 ? { siteKeys } : undefined,
  );
  const collection = mapAnalyticsFacet(facet, context);
  recordPostHogFacetGauges(facet);
  return {
    ...collection,
    facets: { posthog: facet },
  };
}

export async function collectPostHog(
  posthog: PostHogClient,
  context: OpsContext,
): Promise<OpsCollection> {
  const [traffic, topPages, secondary] = await Promise.all([
    posthog.siteTrafficSummary(context.now),
    posthog.topPages24h(),
    Promise.allSettled([
      posthog.webVitalsByHost24h(),
      posthog.topReferrers24h(),
      posthog.eventCountsWindow(POSTHOG_FUNNEL_EVENTS),
    ]),
  ]);

  const webVitals =
    secondary[0].status === "fulfilled" ? secondary[0].value : [];
  const topReferrers =
    secondary[1].status === "fulfilled" ? secondary[1].value : [];
  const funnelCounts =
    secondary[2].status === "fulfilled" ? secondary[2].value : [];

  const sitePageviews = traffic.map((row) => ({
    siteKey: row.siteKey,
    host: row.host,
    pageviews: row.pageviews24h,
  }));
  const collection = mapPostHog(sitePageviews, topPages, context, {
    firstPartyAnalytics: false,
  });
  const posthogFacet = buildPostHogFacet({
    traffic,
    topPages,
    webVitals,
    topReferrers,
    funnelCounts,
    services: context.services,
  });
  recordPostHogFacetGauges(posthogFacet);
  return {
    ...collection,
    facets: { posthog: posthogFacet },
  };
}

/**
 * Collect product analytics from the first-party `@shepherdjerred/analytics`
 * service when `analyticsUrl` is configured, falling back to PostHog Cloud
 * HogQL only while `ANALYTICS_URL` is unset.
 */
export async function collectProductAnalytics(
  options: {
    analyticsUrl?: string;
    posthogApiKey?: string;
    fetch?: Fetch;
  },
  context: OpsContext,
): Promise<OpsCollection> {
  if (options.analyticsUrl !== undefined) {
    return await collectAnalytics(
      new AnalyticsClient({
        baseUrl: options.analyticsUrl,
        ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      }),
      context,
    );
  }
  if (options.posthogApiKey === undefined) {
    throw new Error(
      "ANALYTICS_URL or POSTHOG_PERSONAL_API_KEY is required for the ops snapshot",
    );
  }
  return await collectPostHog(
    new PostHogClient({
      apiKey: options.posthogApiKey,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    }),
    context,
  );
}
