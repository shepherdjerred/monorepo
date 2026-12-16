import type { Chart } from "cdk8s";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import type { HelmValuesForChart } from "@shepherdjerred/homelab/cdk8s/src/misc/typed-helm-parameters.ts";
import {
  dnsEgressRule,
  kubernetesApiEgressRule,
  publicAddressPeer,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { helmApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";

/**
 * Separates 1Password Connect (reaches 1Password cloud over public HTTPS 443,
 * serves Connect API on 8080 exclusively to the operator, no Kubernetes API
 * access) from the operator (reaches Connect API on 8080 and the Kubernetes
 * API to sync Secrets, no external internet access).
 */
export function createOnePasswordNetworkPolicies(chart: Chart): void {
  new KubeNetworkPolicy(chart, "onepassword-connect-netpol", {
    metadata: {
      name: "onepassword-connect-netpol",
      namespace: "1password",
    },
    spec: {
      podSelector: {
        matchLabels: { "app.kubernetes.io/component": "connect" },
      },
      policyTypes: ["Ingress", "Egress"],
      ingress: [
        {
          from: [
            {
              podSelector: {
                matchLabels: { "app.kubernetes.io/component": "operator" },
              },
            },
          ],
          ports: [tcp(8080)],
        },
      ],
      egress: [
        dnsEgressRule(),
        { to: [publicAddressPeer()], ports: [tcp(443)] },
      ],
    },
  });

  new KubeNetworkPolicy(chart, "onepassword-operator-netpol", {
    metadata: {
      name: "onepassword-operator-netpol",
      namespace: "1password",
    },
    spec: {
      podSelector: {
        matchLabels: { "app.kubernetes.io/component": "operator" },
      },
      policyTypes: ["Ingress", "Egress"],
      ingress: [],
      egress: [
        dnsEgressRule(),
        kubernetesApiEgressRule(),
        {
          to: [
            {
              podSelector: {
                matchLabels: { "app.kubernetes.io/component": "connect" },
              },
            },
          ],
          ports: [tcp(8080)],
        },
      ],
    },
  });
}

export function createOnePasswordApp(chart: Chart) {
  createOnePasswordNetworkPolicies(chart);
  // TODO: create the 1password secrets here

  const onePasswordValues: HelmValuesForChart<"connect"> = {
    operator: {
      autoRestart: true,
      create: true,
      pollingInterval: 60,
      resources: {
        requests: {
          cpu: "10m",
          memory: "64Mi",
        },
      },
      token: {
        name: "onepassword-token",
        key: "TOKEN",
      },
    },
    connect: {
      credentialsName: "op-credentials",
      credentialsKey: "1password-credentials.json",
      // Chart defaults each container to a 200m request; 30d pod peak is ~30m / ~30Mi.
      api: {
        resources: {
          requests: {
            cpu: "25m",
            memory: "64Mi",
          },
        },
      },
      sync: {
        resources: {
          requests: {
            cpu: "25m",
            memory: "64Mi",
          },
        },
      },
    },
  };

  return helmApplication(chart, {
    name: "1password",
    namespace: "1password",
    chart: "connect",
    // https://github.com/1Password/connect-helm-charts
    repoUrl: "https://1password.github.io/connect-helm-charts/",
    targetRevision: versions.connect,
    valuesObject: onePasswordValues,
    syncPolicy: {
      automated: { enabled: true, selfHeal: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
