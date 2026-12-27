import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

export function getMediaRuleGroups(): PrometheusRuleSpecGroups[] {
  return [
    {
      name: "media-automation",
      rules: [
        {
          alert: "MediaRuntimeInactive",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            "max by (namespace) (media_runtime_active) == 0",
          ),
          for: "5m",
          keepFiringFor: "10m",
          labels: { severity: "warning", category: "media" },
          annotations: {
            summary:
              "Media automation runtime is inactive (observe/paused mode)",
            description:
              "MediaRuntimeState has been inactive for more than 5 minutes, halting automated acquisitions, downloads, notifications, and retention cleanup. Inspect MediaRuntimeState and storage/worker health before resuming active mode.",
          },
        },
        {
          alert: "MediaOutboxStalled",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            "media_outbox_oldest_age_seconds > 300",
          ),
          for: "1m",
          labels: { severity: "warning", category: "media" },
          annotations: {
            summary: "Media outbox commands are delayed waiting for Temporal",
            description:
              "Committed media automation commands have waited in the outbox for more than 5 minutes without being dispatched, delaying media requests and notifications. Check the Temporal media-network worker health and the outbox dispatch schedule, leaving queued outbox rows intact for retry.",
          },
        },
        {
          alert: "MediaWatchEvidenceStale",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            "time() - media_watch_evidence_oldest_timestamp_seconds > 900 and on (namespace, pod) media_watch_evidence_required == 1 and on (namespace, pod) media_runtime_active == 1",
          ),
          for: "1m",
          labels: { severity: "warning", category: "media" },
          annotations: {
            summary: "Media watch evidence is stale or incomplete",
            description:
              "Active media requesters are missing watch-history evidence from the last 15 minutes, blocking automated library cleanup so unwatched media is not deleted prematurely. Check Plex connectivity and the Temporal watch-evidence reconciliation schedule.",
          },
        },
        {
          alert: "MediaOperationsNeedReconciliation",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            "max by (namespace) (media_operations_reconciling and on (namespace, pod) media_runtime_active == 1) > 0",
          ),
          for: "15m",
          labels: { severity: "warning", category: "media" },
          annotations: {
            summary: "Media operations are awaiting manual reconciliation",
            description:
              "One or more media automation operations have been awaiting reconciliation for over 15 minutes, leaving downstream downloads, notifications, or cleanup gates paused. Inspect the pending operations and verify their recorded external state before retrying writes or clearing gates.",
          },
        },
        {
          alert: "MediaPageRequestsFailing",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            'sum by (namespace, method, route) (increase(media_http_requests_total{outcome="failed"}[30m])) > 1.5',
          ),
          labels: { severity: "warning", category: "media" },
          annotations: {
            summary: escapePrometheusTemplate(
              "Part of the Media site is failing: {{ $labels.method }} {{ $labels.route }}",
            ),
            description:
              "This route answered with a server error more than once in 30 minutes, so a section of the page that reads it shows an error. Search the media-api logs in Loki for media_request_answered_error with this route, then for media_request_failed with the same requestId: it names the error, the field or database code, and the source line.",
          },
        },
        {
          alert: "MediaPageRequestsSlow",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            'sum by (namespace, route) (increase(media_http_requests_total{method="GET",outcome="slow"}[1h])) > 4.5',
          ),
          labels: { severity: "warning", category: "media" },
          annotations: {
            summary: escapePrometheusTemplate(
              "Part of the Media site is slow: {{ $labels.route }}",
            ),
            description:
              "At least five reads of this route took longer than three seconds in the last hour, so a section of the page hangs before it appears. Search the media-api logs in Loki for media_request_slow with this route, and check the route's database query against the size of the library.",
          },
        },
        {
          alert: "MediaPageRequestsRefused",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            'sum by (namespace, route) (increase(media_http_requests_total{method="GET",outcome="refused"}[30m])) > 1.5',
          ),
          labels: { severity: "warning", category: "media" },
          annotations: {
            summary: escapePrometheusTemplate(
              "Part of the Media site is refusing reads: {{ $labels.route }}",
            ),
            description:
              "This read route answered 403 more than once in 30 minutes (for example, stale Plex library access), so a section of the page fails to load. Search the media-api logs in Loki for media_request_refused with this route.",
          },
        },
      ],
    },
  ];
}
