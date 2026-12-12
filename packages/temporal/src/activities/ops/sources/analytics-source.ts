import { AnalyticsClient } from "@shepherdjerred/ops-clients/analytics.ts";
import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import { recordAnalyticsFacetGauges } from "#activities/ops/facets/analytics-facet.ts";
import type { OpsCollection, OpsContext } from "#activities/ops/ops-types.ts";
import { mapAnalyticsFacet } from "#activities/ops/product.ts";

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
  recordAnalyticsFacetGauges(facet);
  return {
    ...collection,
    facets: { analytics: facet },
  };
}

/**
 * Collect product analytics from the first-party `@shepherdjerred/analytics`
 * service. Production always sets `ANALYTICS_URL`.
 */
export async function collectProductAnalytics(
  options: {
    analyticsUrl?: string;
    fetch?: Fetch;
  },
  context: OpsContext,
): Promise<OpsCollection> {
  if (options.analyticsUrl === undefined) {
    throw new Error("ANALYTICS_URL is required for the ops snapshot");
  }
  return await collectAnalytics(
    new AnalyticsClient({
      baseUrl: options.analyticsUrl,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    }),
    context,
  );
}
