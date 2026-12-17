import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

/** Paper ticks every 50 ms at 20 TPS; a longer average tick drops TPS. */
const TSMC_MSPT_BUDGET_MILLISECONDS = 50;
/** Five-minute TPS below this is lag players notice. */
const TSMC_TPS_FLOOR = 18;
/** Keepalive-timeout kicks in 15 minutes that indicate a network or lag event. */
const TSMC_KEEPALIVE_TIMEOUT_SPIKE = 3;
/**
 * The plugin samples the main thread every 15 s, so a sample older than a
 * minute means four missed samples: the main thread is stalled.
 */
const TSMC_STALL_SAMPLE_AGE_SECONDS = 60;

const SCOPE = 'namespace="minecraft-tsmc"';

/**
 * Maintenance deliberately scales the StatefulSet to 0 desired replicas. The
 * same suppression the ServiceProbe alerts use: while it is stopped, a game
 * signal from a terminating pod is expected and must not page.
 */
const UNLESS_STOPPED = `unless on(namespace) (kube_statefulset_replicas{${SCOPE},statefulset="minecraft-tsmc"} == 0)`;

const TSMC_MSPT_HIGH_EXPR = `avg_over_time(thestorm_mspt_milliseconds{${SCOPE},stat="avg"}[10m]) > ${TSMC_MSPT_BUDGET_MILLISECONDS.toString()} ${UNLESS_STOPPED}`;
const TSMC_TPS_LOW_EXPR = `thestorm_tps{${SCOPE},window="5m"} < ${TSMC_TPS_FLOOR.toString()} ${UNLESS_STOPPED}`;
const TSMC_KEEPALIVE_SPIKE_EXPR = `sum by (namespace) (increase(thestorm_keepalive_timeouts_total{${SCOPE}}[15m])) >= ${TSMC_KEEPALIVE_TIMEOUT_SPIKE.toString()} ${UNLESS_STOPPED}`;
const TSMC_MAIN_THREAD_STALLED_EXPR = `thestorm_health_sample_age_seconds{${SCOPE}} > ${TSMC_STALL_SAMPLE_AGE_SECONDS.toString()} ${UNLESS_STOPPED}`;

export function getMinecraftTsmcRuleGroups(): PrometheusRuleSpecGroups[] {
  return [
    {
      name: "minecraft-tsmc-game-health",
      rules: [
        {
          alert: "TsmcTickTimeHigh",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            TSMC_MSPT_HIGH_EXPR,
          ),
          for: "5m",
          labels: { severity: "warning" },
          annotations: {
            summary: "The Storm server ticks are over the 50 ms budget",
            description: escapePrometheusTemplate(
              "The Storm's average tick time over the last 10 minutes is {{ $value | humanize }} ms, above the 50 ms budget, so the server runs below 20 TPS and players see lag. Compare loaded chunks and entities per world on the TSMC game health dashboard and profile minecraft-tsmc-0 with spark.",
            ),
          },
        },
        {
          alert: "TsmcTpsLow",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(TSMC_TPS_LOW_EXPR),
          for: "10m",
          labels: { severity: "warning" },
          annotations: {
            summary: "The Storm server TPS is below 18",
            description: escapePrometheusTemplate(
              "The Storm's 5-minute TPS is {{ $value | humanize }} and has stayed below the 18 TPS floor for 10 minutes, so gameplay is visibly slowed. Check tick time, GC time, and per-world entities on the TSMC game health dashboard.",
            ),
          },
        },
        {
          alert: "TsmcKeepaliveTimeoutSpike",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            TSMC_KEEPALIVE_SPIKE_EXPR,
          ),
          labels: { severity: "warning" },
          annotations: {
            summary: "Players on The Storm are timing out",
            description: escapePrometheusTemplate(
              "The Storm kicked {{ $value | humanize }} players for keepalive timeouts in the last 15 minutes, which points at a main-thread stall, a network fault, or mc-router trouble. Check TPS and ping on the TSMC game health dashboard and mc-router logs.",
            ),
          },
        },
        {
          alert: "TsmcMainThreadStalled",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            TSMC_MAIN_THREAD_STALLED_EXPR,
          ),
          for: "2m",
          labels: { severity: "warning" },
          annotations: {
            summary: "The Storm server main thread is stalled",
            description: escapePrometheusTemplate(
              "The Storm's last main-thread health sample is {{ $value | humanizeDuration }} old, so the server tick has stopped and players are frozen or disconnecting. Capture a thread dump of minecraft-tsmc-0 with spark or jstack before restarting it.",
            ),
          },
        },
      ],
    },
  ];
}
