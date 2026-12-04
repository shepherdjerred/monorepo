import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

/**
 * The `pq-key-exchange-probe` Temporal Schedule runs every 15 minutes and
 * publishes `pq_probe_*` gauges from the infra worker. The gauges keep their
 * last value between runs, so `for: 20m` fires on the second consecutive bad
 * run and one transient failure that the next run clears never alerts. The
 * stale threshold is four missed runs.
 */
export const PQ_PROBE_BAD_RUN_FOR = "20m";
export const PQ_PROBE_STALE_SECONDS = 3600;

// A worker rollout briefly leaves two pods' series for the same endpoint. Keep
// only the pod whose run is newest so an old pod's last value cannot mask, or
// hold open, the verdict of its successor.
const NEWEST_RUN =
  "pq_probe_last_run_timestamp_seconds == on(probe_endpoint) group_left max by(probe_endpoint) (pq_probe_last_run_timestamp_seconds)";

const IDENTITY = "namespace, pod, probe_endpoint";

function expectedPostQuantumAnd(condition: string): string {
  return `(pq_probe_expected_post_quantum == 1 and on(${IDENTITY}) ${condition}) and on(${IDENTITY}) (${NEWEST_RUN})`;
}

/** An endpoint expected to negotiate a hybrid group completed with a classical one. */
export const PQ_KEY_EXCHANGE_REGRESSED_EXPR = expectedPostQuantumAnd(
  "(pq_probe_success == 1 and on(namespace, pod, probe_endpoint) pq_probe_post_quantum == 0)",
);

/** An endpoint expected to negotiate a hybrid group could not be probed. */
export const PQ_PROBE_FAILED_EXPR = expectedPostQuantumAnd(
  "pq_probe_success == 0",
);

export const PQ_PROBE_STALE_EXPR = `(time() - max(pq_probe_last_run_timestamp_seconds) > ${String(PQ_PROBE_STALE_SECONDS)}) or absent(pq_probe_last_run_timestamp_seconds)`;

export function getPqKeyExchangeRuleGroups(): PrometheusRuleSpecGroups[] {
  return [
    {
      name: "pq-key-exchange",
      rules: [
        {
          alert: "PqKeyExchangeRegressed",
          annotations: {
            summary: "Post-quantum key exchange regressed",
            description: escapePrometheusTemplate(
              "{{ $labels.probe_endpoint }} is expected to negotiate a post-quantum hybrid group (X25519MLKEM768) but negotiated a classical one. Read pq_probe_negotiated_group_info for the group, then check what changed on the server: image, runtime, TLS settings, or a proxy in front of it. Expectations live in packages/temporal/src/config/pq-probe-endpoints.ts (AI-1268).",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            PQ_KEY_EXCHANGE_REGRESSED_EXPR,
          ),
          for: PQ_PROBE_BAD_RUN_FOR,
          labels: { severity: "warning" },
        },
        {
          alert: "PqKeyExchangeProbeFailed",
          annotations: {
            summary: "Post-quantum key-exchange probe cannot reach an endpoint",
            description: escapePrometheusTemplate(
              "The key-exchange probe could not complete a TLS handshake with {{ $labels.probe_endpoint }}, so its post-quantum status is unknown. Check the endpoint itself first, then the infra worker's network policy and the pq-key-exchange-probe Schedule logs.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            PQ_PROBE_FAILED_EXPR,
          ),
          for: PQ_PROBE_BAD_RUN_FOR,
          labels: { severity: "warning" },
        },
        {
          alert: "PqKeyExchangeProbeStale",
          annotations: {
            summary: "Post-quantum key-exchange probe is not running",
            description: escapePrometheusTemplate(
              "No pq_probe_* observation has been published for over an hour, so a post-quantum regression would go unnoticed. Inspect the pq-key-exchange-probe Schedule in the prod Temporal namespace and the infra worker (Schedule state, the latest run, pending Activities).",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            PQ_PROBE_STALE_EXPR,
          ),
          for: "15m",
          labels: { severity: "warning" },
        },
      ],
    },
  ];
}
