import { Testing } from "cdk8s";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  PROD_NODE_INTERNAL_IP,
  PROD_NODE_LAN_IP,
} from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import { createCloudflareOperatorResources } from "./cloudflare-operator.ts";

const NetworkPolicySchema = z.object({
  kind: z.literal("NetworkPolicy"),
  metadata: z.object({
    name: z.string(),
    namespace: z.string(),
  }),
  spec: z.object({
    podSelector: z.object({
      matchLabels: z.record(z.string(), z.string()),
    }),
    policyTypes: z.array(z.string()),
    ingress: z.array(z.unknown()),
    egress: z.array(z.unknown()),
  }),
});

type SynthesizedPolicy = z.infer<typeof NetworkPolicySchema>;

function synthPolicies(): SynthesizedPolicy[] {
  const chart = Testing.chart();
  createCloudflareOperatorResources(chart);
  return Testing.synth(chart)
    .map((manifest) => NetworkPolicySchema.safeParse(manifest))
    .filter((result) => result.success)
    .map((result) => result.data);
}

const NON_PUBLIC_CIDRS = [
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "100.64.0.0/10",
];

const PROMETHEUS_SERVER_PEER = {
  namespaceSelector: {
    matchLabels: { "kubernetes.io/metadata.name": "prometheus" },
  },
  podSelector: {
    matchLabels: {
      "app.kubernetes.io/name": "prometheus",
      "app.kubernetes.io/instance": "prometheus-kube-prometheus-prometheus",
    },
  },
};

const DNS_EGRESS_RULE = {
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

describe("cloudflare-operator-system NetworkPolicies", () => {
  test("renders separate Ingress and Egress policies for controller-manager and cloudflared", () => {
    const policies = synthPolicies();
    expect(policies.map((policy) => policy.metadata)).toEqual([
      {
        name: "cloudflare-operator-controller-manager-netpol",
        namespace: "cloudflare-operator-system",
      },
      {
        name: "cloudflared-netpol",
        namespace: "cloudflare-operator-system",
      },
    ]);

    const controller = policies.find(
      (policy) =>
        policy.metadata.name ===
        "cloudflare-operator-controller-manager-netpol",
    );
    expect(controller?.spec).toEqual({
      podSelector: {
        matchLabels: { "control-plane": "controller-manager" },
      },
      policyTypes: ["Ingress", "Egress"],
      ingress: [
        {
          from: [
            { ipBlock: { cidr: "10.244.0.1/32" } },
            { ipBlock: { cidr: "10.244.0.0/32" } },
            { ipBlock: { cidr: `${PROD_NODE_INTERNAL_IP}/32` } },
            { ipBlock: { cidr: `${PROD_NODE_LAN_IP}/32` } },
          ],
          ports: [{ port: 9443, protocol: "TCP" }],
        },
        {
          from: [PROMETHEUS_SERVER_PEER],
          ports: [{ port: 8443, protocol: "TCP" }],
        },
      ],
      egress: [
        DNS_EGRESS_RULE,
        {
          to: [
            { ipBlock: { cidr: `${PROD_NODE_INTERNAL_IP}/32` } },
            { ipBlock: { cidr: `${PROD_NODE_LAN_IP}/32` } },
          ],
          ports: [{ port: 6443, protocol: "TCP" }],
        },
        {
          to: [{ ipBlock: { cidr: "0.0.0.0/0", except: NON_PUBLIC_CIDRS } }],
          ports: [{ port: 443, protocol: "TCP" }],
        },
      ],
    });

    const cloudflared = policies.find(
      (policy) => policy.metadata.name === "cloudflared-netpol",
    );
    expect(cloudflared?.spec).toEqual({
      podSelector: {
        matchLabels: { "cfargotunnel.com/app": "cloudflared" },
      },
      policyTypes: ["Ingress", "Egress"],
      ingress: [
        {
          from: [PROMETHEUS_SERVER_PEER],
          ports: [{ port: 2000, protocol: "TCP" }],
        },
      ],
      egress: [
        DNS_EGRESS_RULE,
        {
          to: [{ ipBlock: { cidr: "0.0.0.0/0", except: NON_PUBLIC_CIDRS } }],
          ports: [
            { port: 7844, protocol: "UDP" },
            { port: 7844, protocol: "TCP" },
            { port: 443, protocol: "TCP" },
          ],
        },
        { to: [{ namespaceSelector: {} }] },
        {
          to: [{ ipBlock: { cidr: `${PROD_NODE_INTERNAL_IP}/32` } }],
          ports: [{ port: 8123, protocol: "TCP" }],
        },
      ],
    });
  });
});
