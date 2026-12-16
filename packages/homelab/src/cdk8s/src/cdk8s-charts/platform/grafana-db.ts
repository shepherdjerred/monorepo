import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { createGrafanaPostgreSQLDatabase } from "@shepherdjerred/homelab/cdk8s/src/resources/postgres/grafana-db.ts";
import { postgresClusterPodLabels } from "@shepherdjerred/homelab/cdk8s/src/resources/postgres/cluster-label.ts";
import {
  dnsEgressRule,
  grafanaPeer,
  kubernetesApiEgressRule,
  postgresOperatorIngressRule,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";

export function createGrafanaDbChart(app: App) {
  // grafana-db deploys to prometheus namespace (where Grafana lives)
  // This is because Grafana is deployed via kube-prometheus-stack (third-party)
  // and we can't add our PostgreSQL CRD to that chart
  const chart = new Chart(app, "grafana-db", {
    namespace: "prometheus",
    disableResourceNameHashes: true,
  });

  createGrafanaPostgreSQLDatabase(chart);

  const clusterLabels = postgresClusterPodLabels("grafana-postgresql");
  new KubeNetworkPolicy(chart, "grafana-postgresql-netpol", {
    metadata: { name: "grafana-postgresql-netpol", namespace: "prometheus" },
    spec: {
      podSelector: { matchLabels: clusterLabels },
      policyTypes: ["Ingress", "Egress"],
      ingress: [
        postgresOperatorIngressRule(),
        { from: [grafanaPeer()], ports: [tcp(5432)] },
        {
          from: [{ podSelector: { matchLabels: clusterLabels } }],
          ports: [tcp(5432), tcp(8008)],
        },
      ],
      egress: [
        dnsEgressRule(),
        kubernetesApiEgressRule(),
        {
          to: [{ podSelector: { matchLabels: clusterLabels } }],
          ports: [tcp(5432), tcp(8008)],
        },
      ],
    },
  });
}
