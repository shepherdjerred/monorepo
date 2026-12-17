import { Testing } from "cdk8s";
import { describe, expect, test } from "vitest";
import {
  PROD_NODE_INTERNAL_IP,
  PROD_NODE_LAN_IP,
} from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import { synthManifests } from "@shepherdjerred/homelab/cdk8s/src/testing/synth-manifests.ts";
import { createTailscaleResources } from "./tailscale.ts";

const PUBLIC_PEER = {
  ipBlock: {
    cidr: "0.0.0.0/0",
    except: ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10"],
  },
};

const DNS_EGRESS = {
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

const KUBE_API_EGRESS = {
  to: [
    { ipBlock: { cidr: `${PROD_NODE_INTERNAL_IP}/32` } },
    { ipBlock: { cidr: `${PROD_NODE_LAN_IP}/32` } },
  ],
  ports: [{ port: 6443, protocol: "TCP" }],
};

const TAILSCALE_CONTROL_EGRESS = {
  to: [PUBLIC_PEER],
  ports: [
    { port: 443, protocol: "TCP" },
    { port: 80, protocol: "TCP" },
    { port: 3478, protocol: "UDP" },
  ],
};

describe("tailscale NetworkPolicies", () => {
  test("renders Ingress and Egress policies for operator and managed proxy pods", () => {
    const chart = Testing.chart();
    createTailscaleResources(chart);
    const policies = synthManifests(chart).of("NetworkPolicy");

    expect(
      policies.map(({ metadata }) => ({
        name: metadata.name,
        namespace: metadata.namespace,
      })),
    ).toEqual([
      { name: "tailscale-operator-netpol", namespace: "tailscale" },
      { name: "tailscale-proxy-netpol", namespace: "tailscale" },
    ]);

    const operator = policies.find(
      ({ metadata }) => metadata.name === "tailscale-operator-netpol",
    );
    expect(operator?.["spec"]).toEqual({
      podSelector: { matchLabels: { app: "operator" } },
      policyTypes: ["Ingress", "Egress"],
      ingress: [],
      egress: [DNS_EGRESS, KUBE_API_EGRESS, TAILSCALE_CONTROL_EGRESS],
    });

    const proxy = policies.find(
      ({ metadata }) => metadata.name === "tailscale-proxy-netpol",
    );
    expect(proxy?.["spec"]).toEqual({
      podSelector: { matchLabels: { "tailscale.com/managed": "true" } },
      policyTypes: ["Ingress", "Egress"],
      ingress: [
        {
          from: [{ ipBlock: { cidr: "0.0.0.0/0" } }],
          ports: [{ port: 1024, endPort: 65_535, protocol: "UDP" }],
        },
      ],
      egress: [
        DNS_EGRESS,
        KUBE_API_EGRESS,
        TAILSCALE_CONTROL_EGRESS,
        {
          to: [
            PUBLIC_PEER,
            { ipBlock: { cidr: "192.168.1.0/24" } },
            { ipBlock: { cidr: "100.64.0.0/10" } },
            { ipBlock: { cidr: "10.244.2.1/32" } },
            { ipBlock: { cidr: "10.244.2.0/32" } },
            { ipBlock: { cidr: "10.244.4.1/32" } },
            { ipBlock: { cidr: "10.244.4.0/32" } },
          ],
          ports: [{ port: 1024, endPort: 65_535, protocol: "UDP" }],
        },
        { to: [{ namespaceSelector: {} }] },
        {
          to: [{ ipBlock: { cidr: `${PROD_NODE_INTERNAL_IP}/32` } }],
          ports: [{ port: 8123, protocol: "TCP" }],
        },
        {
          to: [{ ipBlock: { cidr: `${PROD_NODE_INTERNAL_IP}/32` } }],
          ports: [{ port: 11_080, protocol: "TCP" }],
        },
      ],
    });
  });
});
