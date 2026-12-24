import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

type Rule = NonNullable<PrometheusRuleSpecGroups["rules"]>[number];

/** The latest finished Backup of a schedule did not succeed. */
export function veleroBackupResourceFailedRule(): Rule {
  return {
    alert: "VeleroBackupResourceFailed",
    annotations: {
      summary: escapePrometheusTemplate(
        "Latest completed Velero backup failed for {{ $labels.schedule }}",
      ),
      description: escapePrometheusTemplate(
        "The most recent completed Backup resource for schedule {{ $labels.backup_namespace }}/{{ $labels.schedule }} ended in a Failed or PartiallyFailed state, leaving recent cluster state unprotected until a new run finishes cleanly. Run velero backup describe and velero backup logs on the failed Backup CR to diagnose the error.",
      ),
    },
    expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
      "(max by(backup_namespace,schedule) (velero_schedule_last_terminal_failed and on(namespace,pod,backup_namespace,schedule) (velero_schedule_observation_timestamp_seconds == on(backup_namespace,schedule) group_left max by(backup_namespace,schedule) (velero_schedule_observation_timestamp_seconds))) == 1) and on(backup_namespace,schedule) (max by(backup_namespace,schedule) (velero_schedule_observation_timestamp_seconds) > time() - 900)",
    ),
    for: "5m",
    keepFiringFor: "10m",
    labels: { severity: "warning" },
  };
}
