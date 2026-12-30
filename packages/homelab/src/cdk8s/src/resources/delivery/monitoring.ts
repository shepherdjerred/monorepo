import type { Chart } from "cdk8s";
import {
  PrometheusRule,
  PrometheusRuleSpecGroupsRulesExpr,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com.ts";
import { createServiceMonitor } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/service-monitor.ts";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";
import { transitionRendering } from "@shepherdjerred/homelab/cdk8s/src/release-configuration.ts";

const expr = (expression: string) =>
  PrometheusRuleSpecGroupsRulesExpr.fromString(expression);

const DELIVERY_TARGET = 'namespace="delivery",service="delivery"';
const STALLED_DISPATCH_RUNBOOK =
  "https://github.com/shepherdjerred/monorepo/blob/main/packages/docs/wiki/src/content/docs/how-to/cut-a-homelab-release.md#respond-to-a-stalled-delivery-dispatch";
const PROMOTION_RUNBOOK =
  "https://github.com/shepherdjerred/monorepo/blob/main/packages/docs/wiki/src/content/docs/how-to/cut-a-homelab-release.md#promote-from-beta-or-a-qualification-environment";

/**
 * A queued deployment that has waited this long has outwaited any single
 * legitimate holder. The longest bounded Delivery activity is the control
 * plane's (150 minutes schedule-to-close, packages/temporal/src/workflows/delivery.ts),
 * and self-hosted deployments serialize behind one such holder at a time (D8).
 */
export const DELIVERY_QUEUE_STALL_SECONDS = 3 * 60 * 60;

/**
 * An automatic, approval-free environment that stays behind its desired
 * candidate for over two hours with no queued or active deployment has
 * stopped converging silently (unmet prerequisite, failed prior attempt
 * suppressing automatic re-request, or a stuck dispatch schedule).
 */
export const DELIVERY_DESIRED_VERSION_LAG_SECONDS = 2 * 60 * 60;

/**
 * A foreground content recovery repairs or inspects its target and restores
 * `temporal-delivery-worker` within minutes; a barrier held past fifteen
 * minutes, or held by an intent that is no longer pending, is stuck.
 */
export const DELIVERY_CONTENT_BARRIER_STUCK_SECONDS = 15 * 60;

/** Only rendered with an activated service, so absent bootstrap targets do not alert. */
/**
 * Delivery's post-acceptance monitor (model 4.19) raised an alarm: a firing
 * alert matched the accepted deployment's monitor. Under the `automatic`
 * policy Delivery has already queued a rollback; under `hold` it waits.
 */
const DELIVERY_MONITOR_ALARMED = {
  alert: "DeliveryMonitorAlarmed",
  expr: expr(
    `max by (environment) (delivery_monitor_state{${DELIVERY_TARGET},state="alarmed"}) > 0`,
  ),
  for: "1m",
  labels: { severity: "warning" },
  annotations: {
    summary: "A Delivery monitor saw its accepted deployment alarm",
    message: escapePrometheusTemplate(
      "Delivery's monitor for {{ $labels.environment }} recorded a firing alarm against the accepted deployment. Under the automatic policy a rollback to the last settled selection is queued; under hold, decide in the Delivery web app.",
    ),
  },
};

/** Scout beta's watches settled within 37 minutes; hours mean missing evidence. */
export const DELIVERY_SOURCE_WATCH_HOURS = 6;

/**
 * A promotion source takes no newer automatic release while its accepted one
 * is watched (D3), and a watch has no time limit (W4). Only sources count:
 * elsewhere a newer release replaces a watched one, so successive watches
 * would look like a single long one. The ten-minute lookback keeps a Delivery
 * restart from starting the wait again, and any other state seen in it ends
 * the wait, so two watches separated by a settled one never add up.
 */
const DELIVERY_PROMOTION_SOURCE_HELD = {
  alert: "DeliveryPromotionSourceHeld",
  expr: expr(
    `max by (environment) (last_over_time(delivery_monitor_state{${DELIVERY_TARGET},promotion_source="true",state="watching"}[10m])) > 0 unless on (environment) max by (environment) (last_over_time(delivery_monitor_state{${DELIVERY_TARGET},state!="watching"}[10m]))`,
  ),
  for: `${String(DELIVERY_SOURCE_WATCH_HOURS)}h`,
  labels: { severity: "warning" },
  annotations: {
    summary: escapePrometheusTemplate(
      `{{ $labels.environment }} has held its automatic releases for over ${String(DELIVERY_SOURCE_WATCH_HOURS)} hours`,
    ),
    message: escapePrometheusTemplate(
      "Delivery's monitor for {{ $labels.environment }} has been watching without settling or alarming, so newer automatic releases there are waiting (D3) and nothing new is offered to the environments that promote from it. Run `toolkit deploy monitor {{ $labels.environment }} --json` to see which evidence is missing; too little traffic or a failing Prometheus query both keep it watching. An operator can start a newer release there now; operator requests are not held.",
    ),
    runbook_url: PROMOTION_RUNBOOK,
  },
};

/**
 * One alert per held target: a new holder opens a new alert even while an
 * older one is still firing.
 */
function recoveryRequiredRule(selfHosted: string, holdFor: string) {
  return {
    alert: "DeliveryRecoveryRequired",
    expr: expr(
      `max by (environment, service_id, self_hosted) (delivery_recovery_required_deployments{${DELIVERY_TARGET},${selfHosted}}) > 0`,
    ),
    for: holdFor,
    keepFiringFor: "10m",
    labels: { severity: "warning" },
    annotations: {
      summary: escapePrometheusTemplate(
        "{{ $labels.environment }} requires Delivery recovery",
      ),
      message: escapePrometheusTemplate(
        'A deployment of {{ $labels.environment }} (service {{ $labels.service_id }}) ended recovery-required and keeps its locks. {{ if eq $labels.self_hosted "true" }}It holds the global dispatch barrier (D8). Other deployment claims answer BUSY until it settles.{{ else }}It holds the affected target. If it holds the shared platform lock, claims that need that lock also wait. The independent control-plane upgrade waits for recovery to settle.{{ end }} Find its ID with `toolkit deploy status --json` (recoveryRequired). For an argo deployment, open an intent with `toolkit deploy recover <DEPLOYMENT_ID> --expected-generation <N> --reason <why> --machine`, then settle it with the same `--request-id` and `--operation-id <ARGO_OPERATION_UUID>`. For a worker deployment use `toolkit deploy workers recover <DEPLOYMENT_ID> --machine --expected-generation <N> --reason <why>`; for a static site or Forum, `toolkit deploy sites recover` or `toolkit deploy forum recover` with the same arguments. Never delete the lock row.',
      ),
      runbook_url: STALLED_DISPATCH_RUNBOOK,
    },
  };
}

/** The Delivery control plane's alerts; the monitor alerts load with transition rendering. */
export function deliveryAlertRules(transition: boolean) {
  return [
    {
      alert: "DeliveryUnavailable",
      expr: expr(
        `(up{${DELIVERY_TARGET}} == 0) or absent(up{${DELIVERY_TARGET}})`,
      ),
      for: "5m",
      labels: { severity: "warning" },
      annotations: {
        summary: "Delivery control plane is unavailable",
        message:
          "The database-backed Delivery metrics endpoint is not scraping. Existing workloads may still be healthy; inspect the control plane and use its independent recovery procedure.",
      },
    },
    {
      alert: "DeliveryDispatchDelayed",
      expr: expr(`delivery_outbox_oldest_seconds{${DELIVERY_TARGET}} > 600`),
      for: "5m",
      labels: { severity: "warning" },
      annotations: {
        summary: "Delivery submissions are not reaching Temporal",
        message:
          "A nonterminal deployment has awaited durable Workflow submission acknowledgement for more than ten minutes. Inspect the dispatch Schedule, executor and outbox before retrying.",
      },
    },
    // One alert per held target: a new holder opens a new alert even while an
    // older one is still firing. A self-hosted holder stops every other claim,
    // so it alerts at once; any other waits out the five automatic recovery
    // attempts, five minutes apart.
    recoveryRequiredRule('self_hosted="true"', "5m"),
    recoveryRequiredRule('self_hosted!="true"', "30m"),
    {
      // A recovery intent settles within minutes of its reader running; one
      // still pending an hour later has no reader coming. It blocks
      // control-plane upgrades, new content barriers and the ownership
      // handover even when no deployment is recovery-required any more.
      alert: "DeliveryRecoveryIntentsPending",
      expr: expr(
        `max(delivery_independent_recoveries_pending{${DELIVERY_TARGET}}) > 0 unless on () (max(delivery_recovery_required_deployments{${DELIVERY_TARGET}}) > 0)`,
      ),
      for: "1h",
      labels: { severity: "warning" },
      annotations: {
        summary: escapePrometheusTemplate(
          "{{ $value }} Delivery recovery intent(s) have been pending for over an hour",
        ),
        message: escapePrometheusTemplate(
          "Independent recovery intents or journaled producer restorations have stayed pending for more than an hour. While any is pending, control-plane upgrades and the ownership handover answer BUSY and no new content producer barrier can be taken. List them, oldest first, with `toolkit deploy recovery --pending --json`; each names its deploymentId, which `toolkit deploy status <DEPLOYMENT_ID> --json` shows. Settle an intent whose deployment is still recovery-required with its own reader. Close one whose deployment already ended without needing it with `toolkit deploy recovery <INTENT_ID> --abandon --reason <why> --machine`.",
        ),
        runbook_url: STALLED_DISPATCH_RUNBOOK,
      },
    },
    {
      alert: "DeliveryQueueStalled",
      expr: expr(
        `max by (environment) (delivery_queued_oldest_seconds{${DELIVERY_TARGET}}) > ${String(DELIVERY_QUEUE_STALL_SECONDS)}`,
      ),
      for: "10m",
      keepFiringFor: "10m",
      labels: { severity: "warning" },
      annotations: {
        summary: escapePrometheusTemplate(
          `{{ $labels.environment }} has waited over ${String(DELIVERY_QUEUE_STALL_SECONDS / 3600)} hours to dispatch`,
        ),
        message: escapePrometheusTemplate(
          "A queued deployment of {{ $labels.environment }} has waited {{ $value | humanizeDuration }} without a claim, counting the queued requests a newer set revision superseded. That is longer than any single bounded holder of the dispatch barrier (D8). Check for DeliveryRecoveryRequired first, then a long-running self-hosted deployment, an unmet prerequisite and a paused delivery-dispatch Schedule.",
        ),
        runbook_url: STALLED_DISPATCH_RUNBOOK,
      },
    },
    {
      alert: "DeliveryDesiredVersionLag",
      expr: expr(
        `max by (environment, service_id) (delivery_desired_version_lag_seconds{${DELIVERY_TARGET}}) > ${String(DELIVERY_DESIRED_VERSION_LAG_SECONDS)}`,
      ),
      for: "10m",
      keepFiringFor: "10m",
      labels: { severity: "warning" },
      annotations: {
        summary: escapePrometheusTemplate(
          `{{ $labels.environment }} has lagged behind its desired version for over ${String(DELIVERY_DESIRED_VERSION_LAG_SECONDS / 3600)} hours`,
        ),
        message: escapePrometheusTemplate(
          "Automatic environment {{ $labels.environment }} (service {{ $labels.service_id }}) has remained behind its desired candidate for {{ $value | humanizeDuration }} with no queued or running deployment. Check `toolkit deploy status --json` and `delivery-dispatch` reconcile output for a failed prior release, an unmet prerequisite, or a paused schedule.",
        ),
        runbook_url: STALLED_DISPATCH_RUNBOOK,
      },
    },
    {
      // A running holder is ordinary, a recovery-required one already fires
      // DeliveryRecoveryRequired, and a content recovery holds the lock as its
      // journaled producer barrier until restoration. Any other holder is
      // terminal and settled, yet still blocks every platform deployment:
      // the dispatch sweep releases it within a tick, so this outlasting
      // five minutes means the sweep is not running.
      alert: "DeliveryPlatformLockStranded",
      expr: expr(
        `max by (environment, service_id, holder_status) (delivery_platform_lock_held_seconds{${DELIVERY_TARGET},holder_status!="running",recovery_required="false",producer_barrier="false"})`,
      ),
      for: "5m",
      labels: { severity: "warning" },
      annotations: {
        summary: escapePrometheusTemplate(
          "A {{ $labels.holder_status }} deployment of {{ $labels.environment }} holds the Delivery platform lock",
        ),
        message: escapePrometheusTemplate(
          "The shared-resources platform lock has been held for {{ $value | humanizeDuration }} by a {{ $labels.holder_status }} deployment of {{ $labels.environment }} (service {{ $labels.service_id }}) that is not running, not recovery-required and holds no content producer barrier. Finish and every recovery settlement release it, and the sweep on every delivery-dispatch tick releases any a settled holder kept, so a lock that stays held means that sweep is not running: check the delivery-dispatch Schedule and the reconcile activity. Every deployment needing the platform lock (OpenTofu stacks, cluster admission, delivery-control-plane) answers BUSY and stays queued. Find the holder with `toolkit deploy status --json`, then follow the runbook. Do not start another platform operation until the lock is released.",
        ),
        runbook_url: STALLED_DISPATCH_RUNBOOK,
      },
    },
    {
      alert: "DeliveryContentBarrierStuck",
      expr: expr(
        `max by (environment, service_id, intent_status) (delivery_content_barrier_held_seconds{${DELIVERY_TARGET}} > ${String(DELIVERY_CONTENT_BARRIER_STUCK_SECONDS)} or delivery_content_barrier_held_seconds{${DELIVERY_TARGET},intent_status!="pending"})`,
      ),
      for: "5m",
      labels: { severity: "warning" },
      annotations: {
        summary: escapePrometheusTemplate(
          "{{ $labels.environment }} holds an unrestored Delivery content producer barrier ({{ $labels.intent_status }})",
        ),
        message: escapePrometheusTemplate(
          "A content recovery intent for {{ $labels.environment }} (service {{ $labels.service_id }}, intent status {{ $labels.intent_status }}) has held the global producer barrier for {{ $value | humanizeDuration }} without restoring temporal-delivery-worker. Every Delivery claim answers BUSY until the barrier is restored. Inspect `toolkit deploy recovery --pending --json` (producerBarrierHeld) and finish or restore the same intent with `bun packages/temporal/scripts/rollout/content-delivery-recovery.ts --intent <INTENT_ID> --context admin@torvalds --action inspect` (or `--action repair` when pending).",
        ),
        runbook_url: STALLED_DISPATCH_RUNBOOK,
      },
    },
    {
      // The dispatch sweep already released the rows, so nothing is blocked
      // now; the alert names a transition that still leaks ownership.
      alert: "DeliveryStaleOwnershipReleased",
      expr: expr(
        `sum by (kind) (increase(delivery_stale_ownership_released_total{${DELIVERY_TARGET}}[1h])) > 0`,
      ),
      labels: { severity: "warning" },
      annotations: {
        summary: escapePrometheusTemplate(
          "The Delivery dispatch sweep released a {{ $labels.kind }} a settled deployment kept",
        ),
        message: escapePrometheusTemplate(
          "In the last hour the dispatch sweep released {{ $value }} {{ $labels.kind }} row(s) held by a deployment that was terminal and not recovery-required. Finish, cancellation and every recovery settlement release the target locks, platform lock and active pointer of the deployment themselves, so some path (or a manual database change) made a deployment terminal or cleared recoveryRequired without releasing them. Nothing is blocked now; find the deployment in the Delivery audit rows with action deployment.stale_ownership_released, trace how it became settled and fix that path.",
        ),
        runbook_url: STALLED_DISPATCH_RUNBOOK,
      },
    },
    ...(transition
      ? [DELIVERY_MONITOR_ALARMED, DELIVERY_PROMOTION_SOURCE_HELD]
      : []),
  ];
}

export function createDeliveryMonitoring(
  chart: Chart,
  transition: boolean = transitionRendering(),
) {
  createServiceMonitor(chart, { name: "delivery", port: "http" });
  new PrometheusRule(chart, "delivery-alerts", {
    metadata: { labels: { release: "prometheus" } },
    spec: {
      groups: [
        {
          name: "delivery-control-plane",
          rules: deliveryAlertRules(transition),
        },
      ],
    },
  });
}
