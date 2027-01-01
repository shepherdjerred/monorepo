import type { Chart } from "cdk8s";
import {
  IntOrString,
  KubeDeployment,
  KubeNetworkPolicy,
  KubeService,
  Quantity,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import type { HelmValuesForChart } from "@shepherdjerred/homelab/cdk8s/src/misc/typed-helm-parameters.ts";
import {
  dnsEgressRule,
  kubernetesApiEgressRule,
  publicAddressPeer,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { helmApplication } from "@shepherdjerred/homelab/cdk8s/src/misc/argo/application.ts";
import { catalogPin } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/image-pins.ts";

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

/**
 * Renders 1Password Connect (`connect-api` + `connect-sync`) directly in CDK8s
 * so both containers pin independent immutable `@sha256:` digests. The upstream
 * `connect` chart interpolates a single `.Values.connect.version` into both
 * containers, which cannot represent two distinct image digests.
 */
export function createOnePasswordConnectWorkload(chart: Chart): void {
  const securityContext = {
    capabilities: { drop: ["ALL"] },
    readOnlyRootFilesystem: true,
    allowPrivilegeEscalation: false,
  };
  const sharedMounts = [
    { name: "shared-data", mountPath: "/home/opuser/.op/data" },
    {
      name: "credentials",
      mountPath: "/home/opuser/.op/1password-credentials.json",
      subPath: "1password-credentials.json",
    },
  ];
  const containerResources = {
    requests: {
      cpu: Quantity.fromString("25m"),
      memory: Quantity.fromString("64Mi"),
    },
  };

  new KubeDeployment(chart, "onepassword-connect-deployment", {
    metadata: {
      name: "onepassword-connect",
      namespace: "1password",
      labels: {
        "app.kubernetes.io/component": "connect",
        "app.kubernetes.io/name": "onepassword-connect",
      },
    },
    spec: {
      replicas: 1,
      selector: { matchLabels: { app: "onepassword-connect" } },
      template: {
        metadata: {
          labels: {
            app: "onepassword-connect",
            "app.kubernetes.io/component": "connect",
          },
        },
        spec: {
          securityContext: {
            runAsUser: 999,
            runAsGroup: 999,
            fsGroup: 999,
            runAsNonRoot: true,
            seccompProfile: { type: "RuntimeDefault" },
          },
          volumes: [
            { name: "shared-data", emptyDir: {} },
            {
              name: "credentials",
              secret: {
                secretName: "op-credentials",
                items: [
                  {
                    key: "1password-credentials.json",
                    path: "1password-credentials.json",
                  },
                ],
              },
            },
          ],
          containers: [
            {
              name: "connect-api",
              image: `docker.io/1password/connect-api:${catalogPin("1password/connect-api")}`,
              imagePullPolicy: "IfNotPresent",
              ports: [{ name: "http", containerPort: 8080 }],
              securityContext,
              resources: containerResources,
              env: [
                {
                  name: "OP_SESSION",
                  value: "/home/opuser/.op/1password-credentials.json",
                },
                { name: "OP_BUS_PORT", value: "11220" },
                { name: "OP_BUS_PEERS", value: "localhost:11221" },
                { name: "OP_HTTP_PORT", value: "8080" },
                { name: "OP_LOG_LEVEL", value: "info" },
              ],
              readinessProbe: {
                httpGet: {
                  path: "/health",
                  scheme: "HTTP",
                  port: IntOrString.fromNumber(8080),
                },
                initialDelaySeconds: 15,
              },
              livenessProbe: {
                httpGet: {
                  path: "/heartbeat",
                  scheme: "HTTP",
                  port: IntOrString.fromNumber(8080),
                },
                failureThreshold: 3,
                periodSeconds: 30,
                initialDelaySeconds: 15,
              },
              volumeMounts: sharedMounts,
            },
            {
              name: "connect-sync",
              image: `docker.io/1password/connect-sync:${catalogPin("1password/connect-sync")}`,
              imagePullPolicy: "IfNotPresent",
              ports: [{ name: "http", containerPort: 8081 }],
              securityContext,
              resources: containerResources,
              env: [
                { name: "OP_HTTP_PORT", value: "8081" },
                {
                  name: "OP_SESSION",
                  value: "/home/opuser/.op/1password-credentials.json",
                },
                { name: "OP_BUS_PORT", value: "11221" },
                { name: "OP_BUS_PEERS", value: "localhost:11220" },
                { name: "OP_LOG_LEVEL", value: "info" },
              ],
              readinessProbe: {
                httpGet: {
                  path: "/health",
                  port: IntOrString.fromNumber(8081),
                },
                initialDelaySeconds: 15,
              },
              livenessProbe: {
                httpGet: {
                  path: "/heartbeat",
                  port: IntOrString.fromNumber(8081),
                  scheme: "HTTP",
                },
                failureThreshold: 3,
                periodSeconds: 30,
                initialDelaySeconds: 15,
              },
              volumeMounts: sharedMounts,
            },
          ],
        },
      },
    },
  });

  new KubeService(chart, "onepassword-connect-service", {
    metadata: {
      name: "onepassword-connect",
      namespace: "1password",
      labels: {
        "app.kubernetes.io/component": "connect",
        "app.kubernetes.io/name": "onepassword-connect",
      },
    },
    spec: {
      type: "ClusterIP",
      selector: { app: "onepassword-connect" },
      ports: [
        { name: "connect-sync", port: 8081 },
        { name: "connect-api", port: 8080 },
      ],
    },
  });
}

export function createOnePasswordApp(chart: Chart) {
  createOnePasswordNetworkPolicies(chart);
  createOnePasswordConnectWorkload(chart);
  // TODO: create the 1password secrets here

  const onePasswordValues: HelmValuesForChart<"connect"> = {
    acceptanceTests: {
      healthCheck: {
        // Eliminates the chart's unpinned `curlimages/curl:latest` test pod.
        enabled: false,
      },
    },
    operator: {
      autoRestart: true,
      create: true,
      pollingInterval: 60,
      version: catalogPin("1password/onepassword-operator"),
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
      // Rendered by createOnePasswordConnectWorkload above with independent digests.
      create: false,
      credentialsName: "op-credentials",
      credentialsKey: "1password-credentials.json",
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
