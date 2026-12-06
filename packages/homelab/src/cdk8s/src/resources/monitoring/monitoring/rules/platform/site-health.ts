import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

/**
 * The `site-health-audit-daily` Temporal Schedule runs once per day at 06:15
 * America/Los_Angeles and publishes `site_health_*` gauges from the infra
 * worker. Gauges hold their last value between runs, so `for: 25h` fires only
 * when a failure persists across two consecutive daily runs.
 */
export const SITE_HEALTH_REGRESSION_FOR = "25h";
export const SITE_HEALTH_STALE_SECONDS = 36 * 3600;
/**
 * An infra-worker restart clears in-memory gauges until the next daily run at
 * 06:15 PT. Holding the stale alert for 25h prevents restart noise while still
 * alerting if the daily Schedule stops reporting.
 */
export const SITE_HEALTH_STALE_FOR = "25h";

// A worker rollout briefly exposes two pods' series for the same site. Keep
// only the pod whose run is newest so an old pod's value cannot mask, or hold
// open, the verdict of its successor.
const NEWEST_RUN =
  "site_health_last_run_timestamp_seconds == on(site) group_left max by(site) (site_health_last_run_timestamp_seconds)";

/** Any live site-health check failed on the newest infra-worker probe run. */
export const SITE_HEALTH_REGRESSION_EXPR = `site_health_check_ok == 0 and on(namespace, pod, site) (${NEWEST_RUN})`;

export const SITE_HEALTH_PROBE_STALE_EXPR = `(time() - max(site_health_last_run_timestamp_seconds) > ${String(SITE_HEALTH_STALE_SECONDS)}) or absent(site_health_last_run_timestamp_seconds)`;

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
          for: SITE_HEALTH_REGRESSION_FOR,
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
          for: SITE_HEALTH_STALE_FOR,
          labels: { severity: "warning" },
        },
      ],
    },
  ];
}
