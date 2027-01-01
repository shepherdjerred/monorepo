import type { Chart } from "cdk8s";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  alertmanagerPeer,
  flagsManagementEgress,
  tailnetPeer,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { ALERTMANAGER_GATEWAY_PORT } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/monitoring-auth-gateways.ts";
import {
  AGENTS_ENDPOINT,
  FEEDS_ENDPOINT,
  ORANGE_INTERNAL_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";

import { IRIS_BACKUP_PORT } from "./worker-secrets.ts";

export function createTemporalRepoWorkerNetworkPolicies(
  chart: Chart,
  agentsEnabled: boolean,
): void {
  new KubeNetworkPolicy(chart, "temporal-repo-alertmanager-netpol", {
    metadata: { name: "temporal-repo-alertmanager-netpol" },
    spec: {
      podSelector: { matchLabels: { component: "repo-worker" } },
      policyTypes: ["Egress"],
      egress: [
        {
          to: [alertmanagerPeer()],
          ports: [tcp(ALERTMANAGER_GATEWAY_PORT)],
        },
      ],
    },
  });

  new KubeNetworkPolicy(chart, "temporal-repo-flags-netpol", {
    metadata: { name: "temporal-repo-flags-netpol" },
    spec: {
      podSelector: { matchLabels: { component: "repo-worker" } },
      policyTypes: ["Egress"],
      egress: [flagsManagementEgress()],
    },
  });

  new KubeNetworkPolicy(chart, "temporal-worker-feeds-netpol", {
    metadata: { name: "temporal-worker-feeds-netpol" },
    spec: {
      podSelector: { matchLabels: { component: "repo-worker" } },
      policyTypes: ["Egress"],
      egress: [{ to: [FEEDS_ENDPOINT.peer()], ports: [FEEDS_ENDPOINT.tcp()] }],
    },
  });

  new KubeNetworkPolicy(chart, "temporal-worker-orange-netpol", {
    metadata: { name: "temporal-worker-orange-netpol" },
    spec: {
      podSelector: { matchLabels: { component: "repo-worker" } },
      policyTypes: ["Egress"],
      egress: [
        {
          to: [ORANGE_INTERNAL_ENDPOINT.peer()],
          ports: [ORANGE_INTERNAL_ENDPOINT.tcp()],
        },
      ],
    },
  });

  // The Iris host is a tailnet device, not a cluster service. The tailnet
  // policy limits this to the same port on admin devices.
  new KubeNetworkPolicy(chart, "temporal-repo-iris-backup-netpol", {
    metadata: { name: "temporal-repo-iris-backup-netpol" },
    spec: {
      podSelector: { matchLabels: { component: "repo-worker" } },
      policyTypes: ["Egress"],
      egress: [{ to: [tailnetPeer()], ports: [tcp(IRIS_BACKUP_PORT)] }],
    },
  });

  if (agentsEnabled) {
    new KubeNetworkPolicy(chart, "temporal-repo-agents-netpol", {
      metadata: { name: "temporal-repo-agents-netpol" },
      spec: {
        podSelector: { matchLabels: { component: "repo-worker" } },
        policyTypes: ["Egress"],
        egress: [
          { to: [AGENTS_ENDPOINT.peer()], ports: [AGENTS_ENDPOINT.tcp()] },
        ],
      },
    });
  }
}
