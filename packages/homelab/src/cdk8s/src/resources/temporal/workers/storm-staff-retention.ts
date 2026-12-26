import type { Chart } from "cdk8s";
import { EnvValue, Secret } from "cdk8s-plus-31";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { STORM_STATS_INGEST_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";

/**
 * Lets the infra worker's daily Activity call Storm Stats' staff record
 * retention endpoint: the URL, the ingest listener's token, and the egress
 * rule. The matching ingress rule is in `resources/storm-stats`.
 */
export function createStormStaffRetentionAccess(
  chart: Chart,
): Record<string, EnvValue> {
  new KubeNetworkPolicy(chart, "temporal-worker-storm-stats-netpol", {
    metadata: { name: "temporal-worker-storm-stats-netpol" },
    spec: {
      podSelector: { matchLabels: { component: "infra-worker" } },
      policyTypes: ["Egress"],
      egress: [
        {
          to: [STORM_STATS_INGEST_ENDPOINT.peer()],
          ports: [STORM_STATS_INGEST_ENDPOINT.tcp()],
        },
      ],
    },
  });
  const item = onePasswordSecret(
    chart,
    "temporal-infra-storm-stats-1p",
    "storm-stats",
    { name: "temporal-infra-storm-stats-token" },
  );
  return {
    STORM_STATS_INGEST_URL: EnvValue.fromValue(STORM_STATS_INGEST_ENDPOINT.url),
    STORM_STATS_INGEST_TOKEN: EnvValue.fromSecretValue({
      secret: Secret.fromSecretName(
        chart,
        "temporal-infra-storm-stats-secret",
        item.name,
      ),
      key: "STORM_STATS_INGEST_TOKEN",
    }),
  };
}
