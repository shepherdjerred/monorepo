import * as dashboard from "@grafana/grafana-foundation-sdk/dashboard";
import { exportDashboardWithHelmEscaping } from "./dashboard-export.ts";
import {
  createStatPanel,
  createTimeseriesPanel,
} from "./shared/dashboard-panels.ts";

const PROMETHEUS_DATASOURCE = {
  type: "prometheus",
  uid: "Prometheus",
};

function createMultiVariable(name: string, label: string, query: string) {
  return new dashboard.QueryVariableBuilder(name)
    .label(label)
    .query(query)
    .datasource(PROMETHEUS_DATASOURCE)
    .multi(true)
    .includeAll(true)
    .allValue(".*");
}

/**
 * Builds the "Web Insights" Grafana dashboard for long-term SEO, AI crawler,
 * search indexing, and PageSpeed Insights score trends emitted by the daily
 * `web-insights-monitor-daily` Temporal Schedule.
 */
export function createWebInsightsDashboard() {
  const builder = new dashboard.DashboardBuilder("Web Insights")
    .uid("web-insights")
    .tags(["web-insights", "seo", "ai-bots", "psi"])
    .time({ from: "now-30d", to: "now" })
    .refresh("5m")
    .timezone("browser")
    .editable()
    .withVariable(
      createMultiVariable(
        "site",
        "Site",
        "label_values(web_insights_gsc_clicks_7d, site)",
      ),
    )
    .withVariable(
      createMultiVariable(
        "host",
        "Cloudflare Host",
        "label_values(web_insights_ai_bot_requests_24h, host)",
      ),
    );

  builder.withRow(
    new dashboard.RowBuilder("Overview").gridPos({ x: 0, y: 0, w: 24, h: 1 }),
  );

  builder.withPanel(
    createStatPanel({
      title: "GSC 7d Clicks",
      description:
        "Total Google Search Console clicks over the latest finalized 7-day window across selected sites.",
      query: 'sum(max by (site) (web_insights_gsc_clicks_7d{site=~"$site"}))',
      legend: "clicks",
      gridPos: { x: 0, y: 1, w: 6, h: 4 },
    }),
  );

  builder.withPanel(
    createStatPanel({
      title: "GSC 7d Impressions",
      description:
        "Total Google Search Console impressions over the latest finalized 7-day window across selected sites.",
      query:
        'sum(max by (site) (web_insights_gsc_impressions_7d{site=~"$site"}))',
      legend: "impressions",
      gridPos: { x: 6, y: 1, w: 6, h: 4 },
    }),
  );

  builder.withPanel(
    createStatPanel({
      title: "AI Search Bot Requests (24h)",
      description:
        "Total Cloudflare requests from AI search and citation crawlers over the past 24 hours.",
      query:
        'sum(max by (host) (web_insights_ai_bot_requests_24h{host=~"$host",bot_category="ai_search"}))',
      legend: "ai_search",
      gridPos: { x: 12, y: 1, w: 6, h: 4 },
    }),
  );

  builder.withPanel(
    createStatPanel({
      title: "Lowest Flagship PSI Performance",
      description:
        "Minimum mobile PageSpeed Insights Performance score across flagship sites.",
      query:
        'min(max by (site) (web_insights_psi_score{site=~"$site",category="performance"}))',
      legend: "min performance",
      thresholds: [
        { value: 0, color: "red" },
        { value: 70, color: "yellow" },
        { value: 90, color: "green" },
      ],
      gridPos: { x: 18, y: 1, w: 6, h: 4 },
    }),
  );

  builder.withRow(
    new dashboard.RowBuilder("AI & Search Bot Traffic (Cloudflare)").gridPos({
      x: 0,
      y: 5,
      w: 24,
      h: 1,
    }),
  );

  builder.withPanel(
    createTimeseriesPanel({
      title: "Bot Requests (24h) by Host & Category",
      description:
        "24-hour Cloudflare edge request volume by host and bot category (ai_search, ai_training, search_engine).",
      targets: [
        {
          query:
            'max by (host, bot_category) (web_insights_ai_bot_requests_24h{host=~"$host"})',
          legend: "{{host}} ({{bot_category}})",
        },
      ],
      gridPos: { x: 0, y: 6, w: 12, h: 8 },
    }),
  );

  builder.withPanel(
    createTimeseriesPanel({
      title: "Bot 5xx Error Rate (24h) by Host & Category",
      description:
        "Fraction of classified bot requests returning HTTP 5xx over the past 24 hours.",
      targets: [
        {
          query:
            'max by (host, bot_category) (web_insights_ai_bot_error_rate_24h{host=~"$host"})',
          legend: "{{host}} ({{bot_category}})",
        },
      ],
      unit: "percentunit",
      gridPos: { x: 12, y: 6, w: 12, h: 8 },
    })
      .min(0)
      .max(1),
  );

  builder.withRow(
    new dashboard.RowBuilder(
      "Search Performance (Google Search Console)",
    ).gridPos({
      x: 0,
      y: 14,
      w: 24,
      h: 1,
    }),
  );

  builder.withPanel(
    createTimeseriesPanel({
      title: "GSC 7-Day Clicks by Domain",
      description: "Finalized 7-day rolling Google Search Console clicks.",
      targets: [
        {
          query: 'max by (site) (web_insights_gsc_clicks_7d{site=~"$site"})',
          legend: "{{site}}",
        },
      ],
      gridPos: { x: 0, y: 15, w: 12, h: 8 },
    }),
  );

  builder.withPanel(
    createTimeseriesPanel({
      title: "GSC 7-Day Impressions by Domain",
      description: "Finalized 7-day rolling Google Search Console impressions.",
      targets: [
        {
          query:
            'max by (site) (web_insights_gsc_impressions_7d{site=~"$site"})',
          legend: "{{site}}",
        },
      ],
      gridPos: { x: 12, y: 15, w: 12, h: 8 },
    }),
  );

  builder.withRow(
    new dashboard.RowBuilder("Indexing & Sitemaps (GSC + Bing)").gridPos({
      x: 0,
      y: 23,
      w: 24,
      h: 1,
    }),
  );

  builder.withPanel(
    createTimeseriesPanel({
      title: "Bing Indexed URLs by Domain",
      description: "Latest Bing Webmaster Tools in-index URL count.",
      targets: [
        {
          query: 'max by (site) (web_insights_bing_in_index{site=~"$site"})',
          legend: "{{site}}",
        },
      ],
      gridPos: { x: 0, y: 24, w: 8, h: 8 },
    }),
  );

  builder.withPanel(
    createTimeseriesPanel({
      title: "Bing Crawl Errors by Domain",
      description: "Latest Bing Webmaster Tools crawl errors count.",
      targets: [
        {
          query:
            'max by (site) (web_insights_bing_crawl_errors{site=~"$site"})',
          legend: "{{site}}",
        },
      ],
      gridPos: { x: 8, y: 24, w: 8, h: 8 },
    }),
  );

  builder.withPanel(
    createTimeseriesPanel({
      title: "GSC Registered Sitemaps by Domain",
      description:
        "Number of sitemaps registered in Google Search Console per domain.",
      targets: [
        {
          query:
            'max by (site) (web_insights_gsc_sitemaps_submitted{site=~"$site"})',
          legend: "{{site}}",
        },
      ],
      gridPos: { x: 16, y: 24, w: 8, h: 8 },
    }),
  );

  builder.withRow(
    new dashboard.RowBuilder("Flagship Performance & Freshness").gridPos({
      x: 0,
      y: 32,
      w: 24,
      h: 1,
    }),
  );

  builder.withPanel(
    createTimeseriesPanel({
      title: "Mobile PageSpeed Insights Scores (0-100)",
      description:
        "Daily mobile PageSpeed Insights Lighthouse scores (performance, accessibility, best_practices, seo) for flagship URLs.",
      targets: [
        {
          query:
            'max by (site, category) (web_insights_psi_score{site=~"$site"})',
          legend: "{{site}} ({{category}})",
        },
      ],
      gridPos: { x: 0, y: 33, w: 16, h: 8 },
    })
      .min(0)
      .max(100),
  );

  builder.withPanel(
    createTimeseriesPanel({
      title: "Collector Freshness (Age by Source)",
      description:
        "Seconds since the last successful web-insights collection per upstream source (alert threshold: 36h).",
      targets: [
        {
          query:
            "time() - max by (source) (web_insights_last_run_timestamp_seconds)",
          legend: "{{source}}",
        },
      ],
      unit: "s",
      gridPos: { x: 16, y: 33, w: 8, h: 8 },
    }),
  );

  return builder.build();
}

export function exportWebInsightsDashboardJson(): string {
  return exportDashboardWithHelmEscaping(createWebInsightsDashboard());
}
