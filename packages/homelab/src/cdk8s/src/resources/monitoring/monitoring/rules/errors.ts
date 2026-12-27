import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "./shared.ts";

/**
 * Each project's stored event total, now and earlier. The total lives in the
 * database, so it survives restarts, and comparing totals by project ignores
 * which pod reported them. `increase()` instead counts a pod's first scrape as
 * new events. The older points take a maximum over a range to bridge a missed
 * scrape.
 */
const EVENT_TOTAL = 'bugsink_project_digested_events{job="errors"}';
const TOTAL_NOW = `max by (project) (${EVENT_TOTAL})`;
const TOTAL_HOUR_AGO = `max by (project) (max_over_time(${EVENT_TOTAL}[1h] offset 1h))`;
const TOTAL_DAY_BEFORE = `max by (project) (max_over_time(${EVENT_TOTAL}[6h] offset 25h))`;
const LAST_HOUR = `(${TOTAL_NOW} - ${TOTAL_HOUR_AGO})`;
const USUAL_HOUR = `((${TOTAL_HOUR_AGO} - ${TOTAL_DAY_BEFORE}) / 24)`;

/**
 * Measured over the week to 2026-12-25: 100 fires twice, for bursts that peaked
 * at 240 and 180 events an hour. 75 fires three times and 50 eight times.
 */
const SPIKE_EVENTS_PER_HOUR = 100;
const SPIKE_TIMES_USUAL = 5;

export function getErrorsRuleGroups(): PrometheusRuleSpecGroups[] {
  return [
    {
      name: "errors-health",
      rules: [
        {
          alert: "ErrorsCanonicalProjectConflict",
          annotations: {
            summary: "Errors canonical project identities conflict",
            description:
              "One or more Errors project IDs are quarantined to prevent misrouted events. Check errors_canonical_projects_quarantined in the Errors logs and reconcile the conflicting identity before restarting Errors.",
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            "errors_canonical_project_conflicts > 0",
          ),
          for: "1m",
          labels: { severity: "critical" },
        },
        {
          alert: "ErrorsDown",
          annotations: {
            summary: "Errors service is down",
            description:
              "Prometheus cannot scrape the first-party errors service, interrupting Sentry-envelope error ingestion and console access. Check pod status, container logs, and readiness probes in the errors namespace.",
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            '(up{namespace="errors",service="errors"} == 0) or absent(up{namespace="errors",service="errors"})',
          ),
          for: "5m",
          labels: {
            severity: "critical",
          },
        },
        {
          alert: "ErrorsPostgreSQLNotReady",
          annotations: {
            summary: "Errors PostgreSQL database is not ready",
            description: escapePrometheusTemplate(
              "The errors-postgresql StatefulSet in namespace errors has {{ $value }} ready pods (expected 1), leaving Errors unable to store or query error events. Check the errors-postgresql pod status, PVC mounts, and PostgreSQL logs.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            'kube_statefulset_status_replicas_ready{namespace="errors", statefulset="errors-postgresql"} < 1',
          ),
          for: "5m",
          labels: {
            severity: "critical",
          },
        },
        {
          alert: "ErrorsPVCStorageHigh",
          annotations: {
            summary: "Errors PostgreSQL storage usage is above 85%",
            description: escapePrometheusTemplate(
              "Errors PostgreSQL volume {{ $labels.persistentvolumeclaim }} is {{ $value | humanizePercentage }} full and approaching capacity. Lower per-project retention limits or expand the PersistentVolumeClaim before disk exhaustion.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            `(kubelet_volume_stats_used_bytes{namespace="errors", persistentvolumeclaim=~"pgdata-.*"}
             / kubelet_volume_stats_capacity_bytes{namespace="errors", persistentvolumeclaim=~"pgdata-.*"}) > 0.85`,
          ),
          for: "15m",
          labels: {
            severity: "warning",
          },
        },
        {
          alert: "ErrorsOutboxBacklog",
          annotations: {
            summary: "Errors notification outbox is not draining",
            description: escapePrometheusTemplate(
              "Errors has kept {{ $value }} pending notification outbox rows for over 15 minutes. Check Mail HTTP API connectivity (/v1/messages), MAIL_API_TOKEN, and errors container logs.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            "sum(errors_outbox_pending) > 20",
          ),
          for: "15m",
          labels: {
            severity: "warning",
          },
        },
        {
          alert: "ErrorsEventSpike",
          annotations: {
            summary: "A project is reporting far more errors than usual",
            description: escapePrometheusTemplate(
              "Errors stored {{ $value | humanize }} events from {{ $labels.project }} in the last hour, over five times its hourly average for the day before. Run toolkit errors issues --project {{ $labels.project }} and check what was released.",
            ),
          },
          // A project with no history has no usual hour, and still alerts.
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            `(${LAST_HOUR} > ${String(SPIKE_EVENTS_PER_HOUR)}) unless (${LAST_HOUR} <= ${String(SPIKE_TIMES_USUAL)} * ${USUAL_HOUR})`,
          ),
          for: "5m",
          labels: { severity: "warning" },
        },
      ],
    },
    {
      // Errors cannot store its own failures, so Prometheus watches for them.
      name: "errors-own-failures",
      rules: [
        {
          alert: "ErrorsRequestsFailing",
          annotations: {
            summary: "Errors is answering requests with a server error",
            description: escapePrometheusTemplate(
              "Errors failed about {{ $value | humanize }} {{ $labels.surface }} requests in the last hour. A failed ingest request is a lost event. Search the errors namespace logs for errors_ingest_request_failed, then check PostgreSQL.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            `(label_replace(sum(increase(errors_ingest_events_total{job="errors",status="error"}[1h])), "surface", "ingest", "", "")
 or label_replace(sum(increase(errors_http_request_duration_seconds_count{job="errors",status=~"5..",route!="/readyz"}[1h])), "surface", "console", "", "")) > 0`,
          ),
          labels: { severity: "warning" },
        },
        {
          alert: "ErrorsEventsRefused",
          annotations: {
            summary: "Errors is refusing events",
            description: escapePrometheusTemplate(
              "Errors refused about {{ $value | humanize }} ingest requests as {{ $labels.status }} in the last hour. rate_limited means a project sent more than its allowance, rejected means a malformed or oversized envelope, and disabled means the ingest flag is off.",
            ),
          },
          // None were refused in the two weeks to 2026-12-25. Ten leaves room
          // for a stray public request.
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            'sum by (status) (increase(errors_ingest_events_total{job="errors",status=~"rejected|rate_limited|disabled"}[1h])) > 10',
          ),
          labels: { severity: "warning" },
        },
      ],
    },
  ];
}
