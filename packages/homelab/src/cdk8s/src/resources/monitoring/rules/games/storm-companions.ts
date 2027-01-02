import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/rules/shared.ts";

/** Two restarts in an hour are a loop; one is a crash the next request survives. */
const RESTARTS_PER_HOUR = 2;
/** Above this share of throttled CPU periods, single-threaded services miss their probes. */
const THROTTLED_SHARE = 0.25;

const SCOPE = 'namespace=~"storm-(stats|account|forum|brain)"';

const RESTARTING_EXPR = `round(sum by (namespace, container) (increase(kube_pod_container_status_restarts_total{${SCOPE}}[1h]))) >= ${RESTARTS_PER_HOUR.toString()}`;
const throttlingPeriods = (metric: "throttled_periods" | "periods") =>
  `sum by (namespace, container) (increase(container_cpu_cfs_${metric}_total{${SCOPE},container!=""}[15m]))`;
const THROTTLED_EXPR = `${throttlingPeriods("throttled_periods")} / (${throttlingPeriods("periods")} > 0) > ${THROTTLED_SHARE.toString()}`;

/** One IPv6 /48 can reach about 170, so this takes more than one network. */
const WRONG_CODES_PER_TEN_MINUTES = 250;
const CODE_GUESSING_EXPR = `sum(increase(storm_account_codes_total{outcome="wrong"}[10m])) > ${WRONG_CODES_PER_TEN_MINUTES.toString()}`;

const REFUSED_SECTION_EXPR = `sum by (section) (increase(storm_stats_ingest_refused_sections_total[15m])) > 0`;

/** The services beside the game server: stats, account, forum and brain. */
export function getStormCompanionRuleGroups(): PrometheusRuleSpecGroups[] {
  return [
    {
      name: "storm-companions.alerts",
      rules: [
        {
          alert: "StormCompanionRestarting",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(RESTARTING_EXPR),
          labels: { severity: "warning" },
          annotations: {
            summary: escapePrometheusTemplate(
              "{{ $labels.namespace }} keeps restarting",
            ),
            description: escapePrometheusTemplate(
              "The {{ $labels.container }} container in {{ $labels.namespace }} restarted {{ $value | humanize }} times in the last hour, so its pages and the game server's calls to it fail in between. Check the pod's last termination reason, its previous logs, and whether a slow request blocked its liveness probe.",
            ),
          },
        },
        {
          alert: "StormCompanionCpuThrottled",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(THROTTLED_EXPR),
          for: "15m",
          labels: { severity: "warning" },
          annotations: {
            summary: escapePrometheusTemplate(
              "{{ $labels.namespace }} is short of CPU",
            ),
            description: escapePrometheusTemplate(
              "The {{ $labels.container }} container in {{ $labels.namespace }} was throttled in {{ $value | humanizePercentage }} of its CPU periods, so requests are slow and its liveness probe may fail next. Find the slow request or query before raising the CPU limit.",
            ),
          },
        },
        {
          alert: "StormStatsSectionRefused",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            REFUSED_SECTION_EXPR,
          ),
          labels: { severity: "warning" },
          annotations: {
            summary: escapePrometheusTemplate(
              "Storm Stats is refusing {{ $labels.section }}",
            ),
            description: escapePrometheusTemplate(
              'The game server sent an invalid {{ $labels.section }} section {{ $value | humanize }} times in 15 minutes. Storm Stats stored the rest, so the pages showing it are out of date until this is fixed. The storm-stats log line "storm-stats ingest section refused" names the field and the limit it broke.',
            ),
          },
        },
        {
          alert: "StormAccountCodeGuessing",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            CODE_GUESSING_EXPR,
          ),
          labels: { severity: "warning" },
          annotations: {
            summary: "Someone is guessing Storm Account codes",
            description: escapePrometheusTemplate(
              "{{ $value | humanize }} wrong one-time codes were typed in ten minutes, more than one network can. The limits on tries make a hit very unlikely, but compare the right codes with the issued ones. The storm-account README says how to turn codes off.",
            ),
          },
        },
      ],
    },
  ];
}
