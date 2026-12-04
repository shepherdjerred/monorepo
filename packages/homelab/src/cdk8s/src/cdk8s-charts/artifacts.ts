import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { PostgresqlSpecUsers } from "@shepherdjerred/homelab/cdk8s/generated/imports/acid.zalan.do";
import { closeActivationGate } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/activation.ts";
import { singleAppDatabase } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import {
  nsPeer,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { postgresClusterPodLabels } from "@shepherdjerred/homelab/cdk8s/src/resources/postgres/cluster-label.ts";
import {
  ARTIFACTS_ACTIVE,
  createArtifactsDeployment,
} from "@shepherdjerred/homelab/cdk8s/src/resources/artifacts/index.ts";

export function createArtifactsChart(app: App, active = ARTIFACTS_ACTIVE) {
  const chart = new Chart(app, "artifacts", {
    namespace: "artifacts",
    disableResourceNameHashes: true,
  });
  if (!active) return closeActivationGate(chart);
  new Namespace(chart, "artifacts-namespace", {
    metadata: { name: "artifacts" },
  });
  const database = singleAppDatabase(chart, {
    app: "artifacts",
    provision: true,
    userFlags: [PostgresqlSpecUsers.CREATEDB],
  });
  database.createClusterIngressPolicy(
    "artifacts-pg-netpol",
    { app: "artifacts" },
    { name: "artifacts-pg-netpol" },
  );
  // The pq-key-exchange-probe Schedule (Temporal's infra worker) completes one
  // TLS handshake with this Spilo cluster to read its negotiated key-exchange
  // group; every Spilo cluster shares the image, so this one stands for all.
  new KubeNetworkPolicy(chart, "artifacts-pg-pq-probe-netpol", {
    metadata: { name: "artifacts-pg-pq-probe-netpol" },
    spec: {
      podSelector: {
        matchLabels: postgresClusterPodLabels(database.clusterName),
      },
      policyTypes: ["Ingress"],
      ingress: [
        {
          from: [
            {
              ...nsPeer("temporal"),
              podSelector: { matchLabels: { component: "infra-worker" } },
            },
          ],
          ports: [tcp(5432)],
        },
      ],
    },
  });
  createArtifactsDeployment(chart, database);
  return chart;
}
