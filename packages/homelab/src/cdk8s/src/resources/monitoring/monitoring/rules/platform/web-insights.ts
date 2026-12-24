import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

/**
 * The `web-insights-monitor-daily` Temporal Schedule runs once per day at 06:45
 * America/Los_Angeles and publishes `web_insights_*` gauges from the infra
 * worker. The gauges live in memory, so every worker rollout drops them until
 * the next run. Every rule looks back over two daily runs instead of using a
 * long `for`, which each rollout would reset.
 */
export const WEB_INSIGHTS_LOOKBACK = "49h";
export const WEB_INSIGHTS_ALERT_FOR = "1h";
export const WEB_INSIGHTS_STALE_SECONDS = 36 * 3600;
export const WEB_INSIGHTS_AI_BOT_5XX_THRESHOLD = 0.05;
export const WEB_INSIGHTS_AI_BOT_MIN_REQUESTS = 10;
export const WEB_INSIGHTS_PSI_MIN_SCORE = 70;

function newestPodForSource(source: string): string {
  return `web_insights_last_run_timestamp_seconds{source="${source}"} == on(source) group_left max by(source) (web_insights_last_run_timestamp_seconds{source="${source}"})`;
}

/** The gauge as reported by the newest pod, at every step of the lookback. */
function newestOverLookback(selector: string, source: string): string {
  return `(${selector} and on(namespace, pod) (${newestPodForSource(source)}))[${WEB_INSIGHTS_LOOKBACK}:5m]`;
}

function lastRunWindow(source?: string): string {
  const matcher = source === undefined ? "" : `{source="${source}"}`;
  return `web_insights_last_run_timestamp_seconds${matcher}[${WEB_INSIGHTS_LOOKBACK}]`;
}

/** True once the lookback holds two runs of the source a day apart. */
function twoDailyRuns(source: string): string {
  return `on() (max(max_over_time(${lastRunWindow(source)})) - min(min_over_time(${lastRunWindow(source)})) > 43200)`;
}

/** AI search/citation bots hitting >=5% HTTP 5xx on hosts with >=10 requests/24h. */
export const WEB_INSIGHTS_AI_BOT_5XX_EXPR = `min by(host, bot_category) (min_over_time(${newestOverLookback('web_insights_ai_bot_error_rate_24h{bot_category="ai_search"}', "cloudflare")})) >= ${String(WEB_INSIGHTS_AI_BOT_5XX_THRESHOLD)} and on(host, bot_category) (min by(host, bot_category) (min_over_time(${newestOverLookback('web_insights_ai_bot_requests_24h{bot_category="ai_search"}', "cloudflare")})) >= ${String(WEB_INSIGHTS_AI_BOT_MIN_REQUESTS)}) and ${twoDailyRuns("cloudflare")}`;

/** Flagship site mobile PageSpeed Insights performance or SEO score below 70. */
export const WEB_INSIGHTS_PSI_SCORE_LOW_EXPR = `max by(site, category) (max_over_time(${newestOverLookback('web_insights_psi_score{category=~"performance|seo"}', "psi")})) < ${String(WEB_INSIGHTS_PSI_MIN_SCORE)} and ${twoDailyRuns("psi")}`;

/** Any monitored web-insights source stale for >36h or completely absent. */
export const WEB_INSIGHTS_MONITOR_STALE_EXPR = [
  `(time() - max by(source) (max_over_time(${lastRunWindow()})) > ${String(WEB_INSIGHTS_STALE_SECONDS)})`,
  ...["gsc", "bing", "cloudflare", "psi"].map(
    (source) => `absent_over_time(${lastRunWindow(source)})`,
  ),
].join(" or ");

export function getWebInsightsRuleGroups(): PrometheusRuleSpecGroups[] {
  return [
    {
      name: "web-insights",
      rules: [
        {
          alert: "WebInsightsAiBot5xxRateHigh",
          annotations: {
            summary: escapePrometheusTemplate(
              "AI search bot 5xx error rate high on {{ $labels.host }}",
            ),
            description: escapePrometheusTemplate(
              "AI search and citation crawlers hit >=5% HTTP 5xx (with >=10 requests/24h) on {{ $labels.host }} across consecutive daily runs. Run `toolkit edge bots {{ $labels.host }} --category ai-search --paths` to inspect failing URLs and check Cloudflare edge or origin health.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            WEB_INSIGHTS_AI_BOT_5XX_EXPR,
          ),
          for: WEB_INSIGHTS_ALERT_FOR,
          labels: { severity: "warning" },
        },
        {
          alert: "WebInsightsPsiScoreLow",
          annotations: {
            summary: escapePrometheusTemplate(
              "Low PageSpeed {{ $labels.category }} score on {{ $labels.site }}",
            ),
            description: escapePrometheusTemplate(
              "Mobile PageSpeed Insights recorded a {{ $labels.category }} score below 70 on {{ $labels.site }} across consecutive daily runs. Run `toolkit perf psi https://{{ $labels.site }}/` and `toolkit seo check https://{{ $labels.site }}` to inspect regressions.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            WEB_INSIGHTS_PSI_SCORE_LOW_EXPR,
          ),
          for: WEB_INSIGHTS_ALERT_FOR,
          labels: { severity: "warning" },
        },
        {
          alert: "WebInsightsMonitorStale",
          annotations: {
            summary: escapePrometheusTemplate(
              "Web insights monitor stale for {{ $labels.source }}",
            ),
            description: escapePrometheusTemplate(
              "No fresh web-insights telemetry was published for {{ $labels.source }} in over 36h. Inspect the web-insights-monitor-daily Schedule in the prod Temporal namespace and temporal-infra-worker credentials or logs.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            WEB_INSIGHTS_MONITOR_STALE_EXPR,
          ),
          for: WEB_INSIGHTS_ALERT_FOR,
          labels: { severity: "warning" },
        },
      ],
    },
  ];
}
