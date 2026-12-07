import type { PostHogFacet } from "@shepherdjerred/ops-model/facets.ts";
import {
  posthogSiteDau24h,
  posthogSiteLcpP75Ms,
  posthogSitePageviews24h,
} from "#observability/metrics-ops.ts";

export function recordPostHogFacetGauges(facet: PostHogFacet): void {
  posthogSitePageviews24h.reset();
  posthogSiteDau24h.reset();
  posthogSiteLcpP75Ms.reset();
  for (const site of facet.sites) {
    const labels = { site: site.siteKey ?? site.host, host: site.host };
    posthogSitePageviews24h.set(labels, site.pageviews24h);
    posthogSiteDau24h.set(labels, site.dau24h);
    if (site.p75LcpMs !== null) {
      posthogSiteLcpP75Ms.set(labels, site.p75LcpMs);
    }
  }
}
