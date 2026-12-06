import { Gauge } from "prom-client";
import { register } from "./metrics.ts";

// The daily web-insights monitor resets and populates each source's gauges in
// one synchronous block once that source completes, so scrapes never observe
// half-updated runs. Every label is bounded by `config/web-insights-targets.ts`
// and `shared/web-insights/types.ts`.

export const webInsightsAiBotRequests24h = new Gauge({
  name: "web_insights_ai_bot_requests_24h",
  help: "Cloudflare edge requests from classified AI/search bots over the past 24 hours",
  labelNames: ["host", "bot_category"] as const,
  registers: [register],
});

export const webInsightsAiBotErrorRate24h = new Gauge({
  name: "web_insights_ai_bot_error_rate_24h",
  help: "Fraction (0..1) of classified AI/search bot requests returning HTTP 5xx over the past 24 hours",
  labelNames: ["host", "bot_category"] as const,
  registers: [register],
});

export const webInsightsGscClicks7d = new Gauge({
  name: "web_insights_gsc_clicks_7d",
  help: "Google Search Console clicks over the latest finalized 7-day window",
  labelNames: ["site"] as const,
  registers: [register],
});

export const webInsightsGscImpressions7d = new Gauge({
  name: "web_insights_gsc_impressions_7d",
  help: "Google Search Console impressions over the latest finalized 7-day window",
  labelNames: ["site"] as const,
  registers: [register],
});

export const webInsightsGscSitemapsSubmitted = new Gauge({
  name: "web_insights_gsc_sitemaps_submitted",
  help: "Count of sitemaps registered in Google Search Console for the domain",
  labelNames: ["site"] as const,
  registers: [register],
});

export const webInsightsBingInIndex = new Gauge({
  name: "web_insights_bing_in_index",
  help: "Latest Bing Webmaster Tools indexed URL count for the domain",
  labelNames: ["site"] as const,
  registers: [register],
});

export const webInsightsBingCrawlErrors = new Gauge({
  name: "web_insights_bing_crawl_errors",
  help: "Latest Bing Webmaster Tools crawl error count for the domain",
  labelNames: ["site"] as const,
  registers: [register],
});

export const webInsightsPsiScore = new Gauge({
  name: "web_insights_psi_score",
  help: "Google PageSpeed Insights mobile Lighthouse score (0..100) by category",
  labelNames: ["site", "category"] as const,
  registers: [register],
});

export const webInsightsLastRunTimestamp = new Gauge({
  name: "web_insights_last_run_timestamp_seconds",
  help: "Unix timestamp of the last successful web-insights collection per source",
  labelNames: ["source"] as const,
  registers: [register],
});
