import { Testing } from "cdk8s";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  PROD_NODE_INTERNAL_IP,
  PROD_NODE_LAN_IP,
} from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import { createArgoCdApp, createArgoCdResources } from "./argocd.ts";

const ArgoCdPolicySchema = z.object({
  kind: z.literal("NetworkPolicy"),
  metadata: z.object({
    name: z.string(),
    namespace: z.literal("argocd"),
  }),
  spec: z.object({
    podSelector: z.object({ matchLabels: z.record(z.string(), z.string()) }),
    policyTypes: z.array(z.string()),
    ingress: z.array(z.unknown()),
    egress: z.array(z.unknown()),
  }),
});

const ArgoApplicationSchema = z
  .object({
    kind: z.literal("Application"),
    metadata: z.object({ name: z.literal("argocd") }),
    spec: z.object({
      source: z.object({
        helm: z.object({
          valuesObject: z.object({
            global: z.object({
              networkPolicy: z.object({ create: z.boolean() }),
            }),
          }),
        }),
      }),
    }),
  })
  .loose();

function synthArgoCdPolicies() {
  const chart = Testing.chart();
  createArgoCdResources(chart);
  const policies = Testing.synth(chart).flatMap((manifest) => {
    const parsed = ArgoCdPolicySchema.safeParse(manifest);
    return parsed.success ? [parsed.data] : [];
  });
  return {
    policies,
    byName: new Map(
      policies.map((policy) => [policy.metadata.name, policy.spec]),
    ),
  };
}

function namespaceSelector(name: string) {
  return {
    namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": name } },
  };
}

function argoComponent(component: string) {
  return {
    matchLabels: {
      "app.kubernetes.io/component": component,
      "app.kubernetes.io/instance": "argocd",
    },
  };
}

function argoPeer(component: string) {
  return { podSelector: argoComponent(component) };
}

function tcpPort(port: number) {
  return { port, protocol: "TCP" };
}

function prometheusScrapeRule(port: number) {
  return {
    from: [
      {
        ...namespaceSelector("prometheus"),
        podSelector: {
          matchLabels: {
            "app.kubernetes.io/name": "prometheus",
            "app.kubernetes.io/instance":
              "prometheus-kube-prometheus-prometheus",
          },
        },
      },
    ],
    ports: [tcpPort(port)],
  };
}

const CLUSTER_DNS = {
  to: [
    {
      namespaceSelector: {},
      podSelector: { matchLabels: { "k8s-app": "kube-dns" } },
    },
  ],
  ports: [
    { port: 53, protocol: "UDP" },
    { port: 53, protocol: "TCP" },
  ],
};

const KUBE_APISERVER = {
  to: [
    { ipBlock: { cidr: `${PROD_NODE_INTERNAL_IP}/32` } },
    { ipBlock: { cidr: `${PROD_NODE_LAN_IP}/32` } },
  ],
  ports: [tcpPort(6443)],
};

const PUBLIC_HTTPS = {
  to: [
    {
      ipBlock: {
        cidr: "0.0.0.0/0",
        except: [
          "10.0.0.0/8",
          "172.16.0.0/12",
          "192.168.0.0/16",
          "100.64.0.0/10",
        ],
      },
    },
  ],
  ports: [tcpPort(443)],
};

const TAILNET_HTTPS = {
  to: [{ ipBlock: { cidr: "100.64.0.0/10" } }],
  ports: [tcpPort(443)],
};

const REPO_SERVER_EGRESS = {
  to: [argoPeer("repo-server")],
  ports: [tcpPort(8081)],
};

const REDIS_EGRESS = {
  to: [argoPeer("redis")],
  ports: [tcpPort(6379)],
};

const DEX_EGRESS = {
  to: [argoPeer("dex-server")],
  ports: [tcpPort(5556), tcpPort(5557)],
};

const EXPECTED_SPECS: Readonly<
  Record<string, { component: string; ingress: unknown[]; egress: unknown[] }>
> = {
  "argocd-application-controller-netpol": {
    component: "application-controller",
    ingress: [prometheusScrapeRule(8082)],
    egress: [CLUSTER_DNS, KUBE_APISERVER, REPO_SERVER_EGRESS, REDIS_EGRESS],
  },
  "argocd-applicationset-controller-netpol": {
    component: "applicationset-controller",
    ingress: [prometheusScrapeRule(8080)],
    egress: [
      CLUSTER_DNS,
      KUBE_APISERVER,
      REPO_SERVER_EGRESS,
      REDIS_EGRESS,
      PUBLIC_HTTPS,
    ],
  },
  "argocd-dex-server-netpol": {
    component: "dex-server",
    ingress: [
      {
        from: [argoPeer("server")],
        ports: [tcpPort(5556), tcpPort(5557)],
      },
      prometheusScrapeRule(5558),
    ],
    egress: [CLUSTER_DNS, KUBE_APISERVER, PUBLIC_HTTPS],
  },
  "argocd-notifications-controller-netpol": {
    component: "notifications-controller",
    ingress: [prometheusScrapeRule(9001)],
    egress: [CLUSTER_DNS, KUBE_APISERVER, REPO_SERVER_EGRESS, PUBLIC_HTTPS],
  },
  "argocd-redis-netpol": {
    component: "redis",
    ingress: [
      {
        from: [
          argoPeer("application-controller"),
          argoPeer("applicationset-controller"),
          argoPeer("repo-server"),
          argoPeer("server"),
        ],
        ports: [tcpPort(6379)],
      },
      prometheusScrapeRule(9121),
    ],
    egress: [CLUSTER_DNS],
  },
  "argocd-redis-secret-init-netpol": {
    component: "redis-secret-init",
    ingress: [],
    egress: [CLUSTER_DNS, KUBE_APISERVER],
  },
  "argocd-repo-server-netpol": {
    component: "repo-server",
    ingress: [
      {
        from: [
          argoPeer("application-controller"),
          argoPeer("applicationset-controller"),
          argoPeer("notifications-controller"),
          argoPeer("server"),
        ],
        ports: [tcpPort(8081)],
      },
      prometheusScrapeRule(8084),
    ],
    egress: [
      CLUSTER_DNS,
      REDIS_EGRESS,
      PUBLIC_HTTPS,
      TAILNET_HTTPS,
      { to: [namespaceSelector("charts")], ports: [tcpPort(7370)] },
    ],
  },
  "argocd-server-netpol": {
    component: "server",
    ingress: [
      { from: [namespaceSelector("tailscale")], ports: [tcpPort(8080)] },
      {
        from: [namespaceSelector("cloudflare-operator-system")],
        ports: [tcpPort(8080)],
      },
      {
        from: [
          {
            ...namespaceSelector("prometheus"),
            podSelector: {
              matchLabels: {
                "app.kubernetes.io/name": "prometheus-blackbox-exporter",
                "app.kubernetes.io/instance":
                  "prometheus-prometheus-blackbox-exporter",
              },
            },
          },
        ],
        ports: [tcpPort(8080)],
      },
      prometheusScrapeRule(8083),
    ],
    egress: [
      CLUSTER_DNS,
      KUBE_APISERVER,
      REPO_SERVER_EGRESS,
      REDIS_EGRESS,
      DEX_EGRESS,
    ],
  },
};

describe("argocd NetworkPolicies", () => {
  test("renders Ingress and Egress policies for all 8 argocd components", () => {
    const { policies, byName } = synthArgoCdPolicies();
    expect(policies.map((policy) => policy.metadata.name)).toEqual(
      Object.keys(EXPECTED_SPECS),
    );
    for (const [name, expected] of Object.entries(EXPECTED_SPECS)) {
      expect(byName.get(name), name).toEqual({
        podSelector: argoComponent(expected.component),
        policyTypes: ["Ingress", "Egress"],
        ingress: expected.ingress,
        egress: expected.egress,
      });
    }
  });

  test("disables upstream Helm chart default NetworkPolicies so companion policies are authoritative", () => {
    const chart = Testing.chart();
    createArgoCdApp(chart);
    const application = Testing.synth(chart).find(
      (manifest) => ArgoApplicationSchema.safeParse(manifest).success,
    );
    expect(
      ArgoApplicationSchema.parse(application).spec.source.helm.valuesObject
        .global.networkPolicy.create,
    ).toBe(false);
  });
});
