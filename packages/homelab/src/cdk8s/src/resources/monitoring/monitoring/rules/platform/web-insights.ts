import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

/**
 * The `web-insights-monitor-daily` Temporal Schedule runs once per day at 06:45
 * America/Los_Angeles and publishes `web_insights_*` gauges from the infra
 * worker. Holding every rule for `25h` debounces across two consecutive daily
 * runs and suppresses pod-restart gaps.
 */
export const WEB_INSIGHTS_ALERT_FOR = "25h";
export const WEB_INSIGHTS_STALE_SECONDS = 36 * 3600;
export const WEB_INSIGHTS_AI_BOT_5XX_THRESHOLD = 0.05;
export const WEB_INSIGHTS_AI_BOT_MIN_REQUESTS = 10;
export const WEB_INSIGHTS_PSI_MIN_SCORE = 70;

function newestPodForSource(source: string): string {
  return `web_insights_last_run_timestamp_seconds{source="${source}"} == on(source) group_left max by(source) (web_insights_last_run_timestamp_seconds{source="${source}"})`;
}

/** AI search/citation bots hitting >=5% HTTP 5xx on hosts with >=10 requests/24h. */
export const WEB_INSIGHTS_AI_BOT_5XX_EXPR = `(web_insights_ai_bot_error_rate_24h{bot_category="ai_search"} >= ${String(WEB_INSIGHTS_AI_BOT_5XX_THRESHOLD)} and on(namespace, pod, host, bot_category) (web_insights_ai_bot_requests_24h{bot_category="ai_search"} >= ${String(WEB_INSIGHTS_AI_BOT_MIN_REQUESTS)})) and on(namespace, pod) (${newestPodForSource("cloudflare")})`;

/** Flagship site mobile PageSpeed Insights performance or SEO score below 70. */
export const WEB_INSIGHTS_PSI_SCORE_LOW_EXPR = `web_insights_psi_score{category=~"performance|seo"} < ${String(WEB_INSIGHTS_PSI_MIN_SCORE)} and on(namespace, pod) (${newestPodForSource("psi")})`;

/** Any monitored web-insights source stale for >36h or completely absent. */
export const WEB_INSIGHTS_MONITOR_STALE_EXPR = [
  `(time() - max by(source) (web_insights_last_run_timestamp_seconds) > ${String(WEB_INSIGHTS_STALE_SECONDS)})`,
  'absent(web_insights_last_run_timestamp_seconds{source="gsc"})',
  'absent(web_insights_last_run_timestamp_seconds{source="bing"})',
  'absent(web_insights_last_run_timestamp_seconds{source="cloudflare"})',
  'absent(web_insights_last_run_timestamp_seconds{source="psi"})',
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
