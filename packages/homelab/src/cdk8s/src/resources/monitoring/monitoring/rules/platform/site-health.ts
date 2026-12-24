import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

/**
 * The `site-health-audit-daily` Temporal Schedule runs once per day at 06:15
 * America/Los_Angeles and publishes `site_health_*` gauges from the infra
 * worker. The gauges live in memory, so every worker rollout drops them until
 * the next run. Persistence therefore comes from looking back over two daily
 * runs, never from a long `for`, which each rollout would reset.
 */
export const SITE_HEALTH_LOOKBACK = "49h";
export const SITE_HEALTH_ALERT_FOR = "1h";
export const SITE_HEALTH_STALE_SECONDS = 36 * 3600;

// A worker rollout briefly exposes two pods' series for the same site. Keep
// only the pod whose run is newest so an old pod's value cannot mask, or hold
// open, the verdict of its successor.
const NEWEST_RUN =
  "site_health_last_run_timestamp_seconds == on(site) group_left max by(site) (site_health_last_run_timestamp_seconds)";

const LAST_RUN_WINDOW = `site_health_last_run_timestamp_seconds[${SITE_HEALTH_LOOKBACK}]`;

/**
 * A check that failed on every run in the lookback, given at least two runs a
 * day apart. Without the second condition a new site, or a missed run, would
 * alert on a single failure.
 */
export const SITE_HEALTH_REGRESSION_EXPR = `max by(site, check) (max_over_time((site_health_check_ok and on(namespace, pod, site) (${NEWEST_RUN}))[${SITE_HEALTH_LOOKBACK}:5m])) == 0 and on(site) (max by(site) (max_over_time(${LAST_RUN_WINDOW})) - min by(site) (min_over_time(${LAST_RUN_WINDOW})) > 43200)`;

export const SITE_HEALTH_PROBE_STALE_EXPR = `(time() - max(max_over_time(${LAST_RUN_WINDOW})) > ${String(SITE_HEALTH_STALE_SECONDS)}) or absent_over_time(${LAST_RUN_WINDOW})`;

export function getSiteHealthRuleGroups(): PrometheusRuleSpecGroups[] {
  return [
    {
      name: "site-health",
      rules: [
        {
          alert: "SiteHealthRegression",
          annotations: {
            summary: escapePrometheusTemplate(
              "Site health check failed: {{ $labels.site }} ({{ $labels.check }})",
            ),
            description: escapePrometheusTemplate(
              "The daily live site-health probe recorded {{ $labels.check }} == 0 for {{ $labels.site }} across consecutive runs. Inspect the site-health-audit-daily Schedule logs in the prod Temporal namespace for the exact failure detail, verify live headers and discovery files on {{ $labels.site }}, and check expectations in packages/temporal/src/config/site-health-targets.ts.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            SITE_HEALTH_REGRESSION_EXPR,
          ),
          for: SITE_HEALTH_ALERT_FOR,
          labels: { severity: "warning" },
        },
        {
          alert: "SiteHealthProbeStale",
          annotations: {
            summary: "Daily live site-health probe is not running",
            description: escapePrometheusTemplate(
              "No site_health_* observation has been published recently, so live regressions across public/hidden sites and www redirects would go unnoticed. Inspect the site-health-audit-daily Schedule in the prod Temporal namespace and the infra worker (Schedule state, latest run, pending Activities).",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            SITE_HEALTH_PROBE_STALE_EXPR,
          ),
          for: SITE_HEALTH_ALERT_FOR,
          labels: { severity: "warning" },
        },
      ],
    },
  ];
}
