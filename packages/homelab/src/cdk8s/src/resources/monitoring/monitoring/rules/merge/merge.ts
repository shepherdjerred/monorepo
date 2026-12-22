import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

const MERGE_RUNBOOK_URL =
  "https://github.com/shepherdjerred/monorepo/blob/main/packages/docs/wiki/src/content/docs/how-to/operate-merge-train-first.md";

/**
 * Forty-five minutes without a non-idle Merge Train or batch transition while
 * work is active and main CI is green. Covers stuck trains without paging
 * during idle queues or red-main holds.
 */
export const MERGE_TRAIN_STALL_SECONDS = 45 * 60;

/**
 * Fifteen minutes without a completed `prod/merge-tick` Temporal schedule run
 * while ops-snapshot observations are fresh (`merge-tick` runs every 30s).
 */
export const MERGE_TICK_STALE_SECONDS = 15 * 60;

/**
 * Two hours of queue wait alongside at least three waiting batches while main
 * CI is green.
 */
export const MERGE_QUEUE_BACKLOG_AGE_SECONDS = 2 * 60 * 60;
export const MERGE_QUEUE_BACKLOG_MIN_BATCHES = 3;

const MERGE_TICK_SELECTOR =
  'temporal_namespace="prod",schedule_id="merge-tick"';

export function getMergeRuleGroups(): PrometheusRuleSpecGroups[] {
  return [
    {
      name: "merge-queue-health",
      rules: [
        {
          alert: "MergeTrainStalled",
          annotations: {
            summary: "Merge train has made no progress for over 45 minutes",
            description: escapePrometheusTemplate(
              "Active Merge Train or queued batches have not recorded a state transition for {{ $value | humanizeDuration }} while main CI is green. Inspect `toolkit merge trains --json`, `toolkit merge list --needs-action --json`, and the Woodpecker merge-train pipeline before intervening.",
            ),
            runbook_url: MERGE_RUNBOOK_URL,
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            `(
  (time() - max(merge_train_last_progress_timestamp_seconds) > ${String(MERGE_TRAIN_STALL_SECONDS)})
  and on () (max(merge_train_last_progress_timestamp_seconds) > 0)
  and on () (
    sum(merge_train_active_count) > 0
    or sum(merge_queue_batches{state=~"queued|checking|ready"}) > 0
  )
)
unless on () (max(merge_main_ci_red) > 0)`,
          ),
          for: "10m",
          labels: { severity: "warning", category: "ci" },
        },
        {
          alert: "MergeConfigExtensionErrors",
          annotations: {
            summary:
              "Merge train pipelines are failing with Woodpecker config errors",
            description: escapePrometheusTemplate(
              '{{ $value | printf "%.0f" }} Merge Train pipeline(s) ended with workflow-less Woodpecker config-extension errors in the last 15 minutes, blocking all automated landings. Check woodpecker-config-extension pod logs and `toolkit merge trains --json`.',
            ),
            runbook_url: MERGE_RUNBOOK_URL,
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            "max(increase(merge_train_config_errors_total[15m])) >= 2",
          ),
          for: "2m",
          labels: { severity: "critical", category: "ci" },
        },
        {
          alert: "MergeTickStale",
          annotations: {
            summary: "Merge tick schedule has not succeeded in over 15 minutes",
            description:
              "Temporal schedule prod/merge-tick (which runs every 30 seconds to drive Hub Merge Queue claims and transitions) has not completed successfully in over 15 minutes while schedule observations remain fresh. Check the prod/merge-tick schedule in Temporal UI and temporal-workflows-worker logs.",
            runbook_url: MERGE_RUNBOOK_URL,
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            `(
  (time() - max(last_over_time(temporal_schedule_last_success_timestamp_seconds{${MERGE_TICK_SELECTOR}}[20m])) > ${String(MERGE_TICK_STALE_SECONDS)})
  or absent_over_time(temporal_schedule_last_success_timestamp_seconds{${MERGE_TICK_SELECTOR}}[20m])
)
and on () (
  max(last_over_time(temporal_schedule_observation_timestamp_seconds{${MERGE_TICK_SELECTOR}}[20m])) > time() - 1800
)`,
          ),
          for: "5m",
          labels: { severity: "warning", category: "ci" },
        },
        {
          alert: "MergeQueueBacklogGrowing",
          annotations: {
            summary: "Merge queue backlog has waited over 2 hours",
            description: escapePrometheusTemplate(
              `At least ${String(MERGE_QUEUE_BACKLOG_MIN_BATCHES)} Merge Queue batches are waiting and the oldest has waited {{ $value | humanizeDuration }} while main CI is green. Inspect \`toolkit merge trains --json\`, Woodpecker queue depth, and stuck PR batches in Hub Merge.`,
            ),
            runbook_url: MERGE_RUNBOOK_URL,
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            `(
  max(merge_queue_oldest_queued_age_seconds) > ${String(MERGE_QUEUE_BACKLOG_AGE_SECONDS)}
  and on () (sum(merge_queue_batches{state=~"queued|checking|ready"}) >= ${String(MERGE_QUEUE_BACKLOG_MIN_BATCHES)})
)
unless on () (max(merge_main_ci_red) > 0)`,
          ),
          for: "15m",
          labels: { severity: "warning", category: "ci" },
        },
      ],
    },
  ];
}
