import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

/**
 * The application starts on an empty lake volume and rebuilds it from S3 in
 * the background, so its own health no longer shows that the lake is missing.
 *
 * No `absent()` guard: the gauge comes from the same role's metric sweep as
 * `scout_durable_notification_intents`, so `ScoutDurableSweepMissing` already
 * fires when that sweep, or the application, is down.
 */
export function getScoutReportLakeRuleGroup(): PrometheusRuleSpecGroups {
  return {
    name: "scout-report-lake",
    rules: [
      {
        alert: "ScoutReportLakeNotPublished",
        annotations: {
          summary: "Scout has no published report lake",
          description: escapePrometheusTemplate(
            "Scout {{ $labels.environment }} has no readable report lake build. The gateway and activity-worker pods refuse to start without one, so the Discord bot and match processing are down, and reports say their data is being rebuilt. If the volume was not replaced on purpose, check its mount and consider restoring its backup. Otherwise the report-lake-fold Schedule rebuilds the lake, and the first build is estimated to take an hour or more; check that its Workflow is running.",
          ),
        },
        expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
          "min by (environment) (report_lake_published) < 1",
        ),
        for: "5m",
        labels: { severity: "critical" },
      },
    ],
  };
}
