import type { Chart } from "cdk8s";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { Namespace } from "cdk8s-plus-31";
import type { HelmValuesForChart } from "@shepherdjerred/homelab/cdk8s/src/misc/typed-helm-parameters.ts";
import { CI_NODE_TOLERATION } from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import {
  dnsEgressRule,
  kubernetesApiEgressRule,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { helmApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import {
  catalogPin,
  chartRevision,
} from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/image-pins.ts";

export function createNfdNamespace(chart: Chart): void {
  new Namespace(chart, `nfd-namespace`, {
    metadata: {
      name: `node-feature-discovery`,
      labels: {
        "pod-security.kubernetes.io/enforce": "privileged",
      },
    },
  });
}

/**
 * NFD master, worker, and gc pods communicate exclusively via Kubernetes
 * `NodeFeature` CRDs (no in-cluster Service); deny all ingress and allow only
 * DNS and Kubernetes API egress.
 */
export function createNfdNetworkPolicy(chart: Chart): void {
  new KubeNetworkPolicy(chart, "node-feature-discovery-netpol", {
    metadata: {
      name: "node-feature-discovery-netpol",
      namespace: "node-feature-discovery",
    },
    spec: {
      podSelector: {},
      policyTypes: ["Ingress", "Egress"],
      ingress: [],
      egress: [dnsEgressRule(), kubernetesApiEgressRule()],
    },
  });
}

export function createNfdApp(chart: Chart) {
  createNfdNamespace(chart);
  createNfdNetworkPolicy(chart);

  // The worker is a per-node DaemonSet; it must label the tainted CI node too
  // (its pre-taint pod there raised KubeDaemonSetMisScheduled).
  const nfdValues: HelmValuesForChart<"node-feature-discovery"> = {
    image: {
      tag: catalogPin("nfd/node-feature-discovery"),
    },
    worker: {
      tolerations: [CI_NODE_TOLERATION],
    },
  };

  helmApplication(chart, {
    name: "nfd",
    namespace: "node-feature-discovery",
    chart: "node-feature-discovery",
    repoUrl: "registry.k8s.io/nfd/charts",
    targetRevision: chartRevision("node-feature-discovery"),
    valuesObject: nfdValues,
    syncPolicy: {
      automated: { enabled: true, selfHeal: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
