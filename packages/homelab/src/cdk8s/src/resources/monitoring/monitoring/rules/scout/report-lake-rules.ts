import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

/**
 * The application starts on an empty lake volume and rebuilds it from S3 in
 * the background, so its own health no longer shows that the lake is missing.
 *
 * Every role exports the gauge but only the application sets it, so any other
 * role reads 0 on a healthy deployment.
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
            "Scout {{ $labels.environment }} has no readable report lake build. Pods that read the lake refuse to start without one: match processing is down, and in prod the Discord bot too. Reports say their data is being rebuilt. If the volume was not replaced on purpose, check its mount and consider restoring its backup. Otherwise the report-lake-fold Schedule rebuilds the lake, and the first build can take an hour or more, and older crawl days arrive later; check that its Workflow is running. If the application itself keeps restarting, read its startup error.",
          ),
        },
        expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
          'min by (environment) (report_lake_published{role="application"}) < 1',
        ),
        for: "5m",
        labels: { severity: "critical" },
      },
    ],
  };
}
