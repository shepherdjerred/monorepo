import type { AnalyticsFacet } from "@shepherdjerred/ops-model/facets.ts";
import {
  analyticsSiteDau24h,
  analyticsSiteLcpP75Ms,
  analyticsSitePageviews24h,
} from "#observability/metrics-ops.ts";

export function recordAnalyticsFacetGauges(facet: AnalyticsFacet): void {
  analyticsSitePageviews24h.reset();
  analyticsSiteDau24h.reset();
  analyticsSiteLcpP75Ms.reset();
  for (const site of facet.sites) {
    const labels = { site: site.siteKey ?? site.host, host: site.host };
    analyticsSitePageviews24h.set(labels, site.pageviews24h);
    analyticsSiteDau24h.set(labels, site.dau24h);
    if (site.p75LcpMs !== null) {
      analyticsSiteLcpP75Ms.set(labels, site.p75LcpMs);
    }
  }
}
