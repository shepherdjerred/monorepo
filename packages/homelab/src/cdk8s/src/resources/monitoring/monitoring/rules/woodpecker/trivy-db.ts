import type { PrometheusRuleSpecGroupsRules } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";

export const CI_TRIVY_DB_REFRESH_ACTIVITY = "ci-trivy-db-refresh";
export const TRIVY_DB_REFRESH_STALE_SECONDS = 18 * 60 * 60;

function maintenanceWorkerStaleExpression(
  maintenanceJob: string,
  maximumAgeSeconds: number,
): string {
  return `
or (
  absent(
    kubernetes_maintenance_last_success_timestamp_seconds{
      maintenance_job="${maintenanceJob}"
    }
  )
  and on() (
    time() - max(
      temporal_worker_app_process_start_time_seconds{
        namespace="woodpecker-ci",
        pod=~"temporal-maintenance-worker-.*"
      }
    ) > ${String(maximumAgeSeconds)}
    or time() - max(
      kube_pod_start_time{
        namespace="woodpecker-ci",
        pod=~"temporal-maintenance-worker-.*"
      }
    ) > ${String(maximumAgeSeconds)}
    or on() (
      kube_deployment_status_condition{
        namespace="woodpecker-ci",
        deployment="temporal-maintenance-worker",
        condition="Progressing",
        status="false"
      } == 1
      or on() (
        kube_deployment_status_condition{
          namespace="woodpecker-ci",
          deployment="temporal-maintenance-worker",
          condition="Progressing",
          status="true",
          reason="NewReplicaSetAvailable"
        } == 1
        and on() (
          absent(
            kube_deployment_status_replicas_available{
              namespace="woodpecker-ci",
              deployment="temporal-maintenance-worker"
            }
          )
          or max(
            kube_deployment_status_replicas_available{
              namespace="woodpecker-ci",
              deployment="temporal-maintenance-worker"
            }
          ) == 0
          or absent(
            up{
              namespace="woodpecker-ci",
              service="temporal-maintenance-worker-app-metrics"
            }
          )
        )
      )
    )
  )
)`;
}

function maintenanceJobStaleExpression(
  maintenanceJob: string,
  maximumAgeSeconds: number,
): string {
  return `(
  time() - kubernetes_maintenance_last_success_timestamp_seconds{
    maintenance_job="${maintenanceJob}"
  } > ${String(maximumAgeSeconds)}
)
${maintenanceWorkerStaleExpression(maintenanceJob, maximumAgeSeconds)}`;
}

export function getMaintenanceWorkerStaleAlertRules(activities: {
  readonly bunCacheGc: string;
  readonly turboCacheClean: string;
}): PrometheusRuleSpecGroupsRules[] {
  return [
    {
      alert: "WoodpeckerBunCacheCollectorStale",
      annotations: {
        summary: "Woodpecker Bun cache cleanup has stalled",
        description:
          "The Woodpecker Bun cache garbage-collection job has not succeeded in the last 20 minutes, allowing the shared Bun cache volume to fill unchecked. Check the temporal-maintenance-worker deployment in woodpecker-ci and the ci-bun-cache-gc schedule in the Temporal UI.",
      },
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        maintenanceJobStaleExpression(activities.bunCacheGc, 1200),
      ),
      for: "1m",
      labels: {
        severity: "warning",
        category: "ci",
        namespace: "woodpecker-ci",
      },
    },
    {
      alert: "TurboCacheCleanupStale",
      annotations: {
        summary: "Turborepo cache cleanup has not succeeded in 36 hours",
        description:
          "The daily Turborepo cache cleanup job has not succeeded in 36 hours, risking unbounded cache storage growth. Check the turbo-cache-clean schedule in the Temporal UI and inspect the temporal-maintenance-worker logs in woodpecker-ci.",
      },
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        maintenanceJobStaleExpression(activities.turboCacheClean, 129_600),
      ),
      for: "1m",
      labels: {
        severity: "warning",
        category: "ci",
        namespace: "ci-cache",
      },
    },
    {
      alert: "TrivyDbRefreshStale",
      annotations: {
        summary: "Trivy vulnerability DB refresh has not succeeded in 18 hours",
        description:
          "The six-hour Trivy vulnerability database refresh job has not succeeded in 18 hours, leaving CI and scheduled scans on a stale advisory database. Check the ci-trivy-db-refresh schedule in the Temporal UI and inspect the temporal-maintenance-worker logs in woodpecker-ci.",
      },
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        maintenanceJobStaleExpression(
          CI_TRIVY_DB_REFRESH_ACTIVITY,
          TRIVY_DB_REFRESH_STALE_SECONDS,
        ),
      ),
      for: "1m",
      labels: {
        severity: "warning",
        category: "ci",
        namespace: "woodpecker-ci",
      },
    },
  ];
}
