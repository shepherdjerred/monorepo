import { Testing } from "cdk8s";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  KubeNetworkPolicy,
  type NetworkPolicySpec,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { PROD_NODE_INTERNAL_IP } from "./nodes.ts";
import {
  blackboxProbeIngressRule,
  cloudflareTunnelIngressRule,
  discordVoiceRtpEgressRule,
  dnsEgressRule,
  externalHttpsEgressRule,
  flagsEgress,
  flagsManagementEgress,
  homeAssistantEgressRule,
  intraNamespaceRule,
  nsPeer,
  otlpEgress,
  postgresEgress,
  prometheusIngressRule,
  seaweedfsEgress,
  tailnetHttpsEgressRule,
  tailscaleIngressRule,
  tcp,
} from "./network-policies.ts";

const Policy = z.object({
  spec: z.object({
    ingress: z.array(z.unknown()).optional(),
    egress: z.array(z.unknown()).optional(),
  }),
});

type Rules = Pick<NetworkPolicySpec, "ingress" | "egress">;

/** The rules as a NetworkPolicy renders them, after cdk8s resolves ports. */
function render(rules: Rules) {
  const chart = Testing.chart();
  new KubeNetworkPolicy(chart, "policy", {
    spec: { podSelector: {}, ...rules },
  });
  return Policy.parse(Testing.synth(chart)[0]).spec;
}

const namespace = (name: string) => ({
  namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": name } },
});
const port = (number: number, protocol = "TCP") => ({ port: number, protocol });

describe("network policy peer library", () => {
  test("a namespace peer selects by the namespace name label", () => {
    expect(
      render({ ingress: [{ from: [nsPeer("temporal")] }] }).ingress,
    ).toEqual([{ from: [namespace("temporal")] }]);
  });

  test("tcp renders a numeric TCP port", () => {
    expect(render({ ingress: [{ ports: [tcp(7233)] }] }).ingress).toEqual([
      { ports: [port(7233)] },
    ]);
  });

  test("ingress rules name their source namespace and only the given ports", () => {
    expect(
      render({
        ingress: [
          tailscaleIngressRule([8080]),
          cloudflareTunnelIngressRule([3000, 3001]),
          prometheusIngressRule([9090]),
          blackboxProbeIngressRule(8080),
        ],
      }).ingress,
    ).toEqual([
      { from: [namespace("tailscale")], ports: [port(8080)] },
      {
        from: [namespace("cloudflare-operator-system")],
        ports: [port(3000), port(3001)],
      },
      {
        from: [
          {
            ...namespace("prometheus"),
            podSelector: {
              matchLabels: {
                "app.kubernetes.io/name": "prometheus",
                "app.kubernetes.io/instance":
                  "prometheus-kube-prometheus-prometheus",
              },
            },
          },
        ],
        ports: [port(9090)],
      },
      {
        from: [
          {
            ...namespace("prometheus"),
            podSelector: {
              matchLabels: {
                "app.kubernetes.io/name": "prometheus-blackbox-exporter",
                "app.kubernetes.io/instance":
                  "prometheus-prometheus-blackbox-exporter",
              },
            },
          },
        ],
        ports: [port(8080)],
      },
    ]);
  });

  test("an edge rule without ports omits the ports key rather than rendering an empty list", () => {
    expect(
      render({
        ingress: [
          tailscaleIngressRule(),
          cloudflareTunnelIngressRule(),
          intraNamespaceRule(),
        ],
      }).ingress,
    ).toEqual([
      { from: [namespace("tailscale")] },
      { from: [namespace("cloudflare-operator-system")] },
      { from: [{ podSelector: {} }] },
    ]);
  });

  test("egress rules reach the shared in-cluster services on their fixed ports", () => {
    expect(
      render({
        egress: [
          dnsEgressRule(),
          flagsEgress(),
          flagsManagementEgress(),
          otlpEgress(),
          seaweedfsEgress(),
          postgresEgress("tracker-postgresql"),
          homeAssistantEgressRule(),
          externalHttpsEgressRule(),
          tailnetHttpsEgressRule(),
          discordVoiceRtpEgressRule(),
        ],
      }).egress,
    ).toEqual([
      {
        to: [
          {
            namespaceSelector: {},
            podSelector: { matchLabels: { "k8s-app": "kube-dns" } },
          },
        ],
        ports: [port(53, "UDP"), port(53)],
      },
      { to: [namespace("flags")], ports: [port(7361)] },
      { to: [namespace("flags")], ports: [port(7360)] },
      { to: [namespace("alloy-gateway")], ports: [port(4318)] },
      {
        to: [
          {
            ...namespace("seaweedfs"),
            podSelector: {
              matchLabels: {
                "app.kubernetes.io/name": "seaweedfs",
                "app.kubernetes.io/instance": "seaweedfs",
                "app.kubernetes.io/component": "s3",
              },
            },
          },
        ],
        ports: [port(8333)],
      },
      {
        to: [
          {
            podSelector: {
              matchLabels: { "cluster-name": "tracker-postgresql" },
            },
          },
        ],
        ports: [port(5432)],
      },
      {
        to: [{ ipBlock: { cidr: `${PROD_NODE_INTERNAL_IP}/32` } }],
        ports: [port(8123)],
      },
      {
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
        ports: [port(443)],
      },
      {
        to: [{ ipBlock: { cidr: "100.64.0.0/10" } }],
        ports: [port(443)],
      },
      {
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
        ports: [
          { port: 19_294, endPort: 19_344, protocol: "UDP" },
          { port: 50_000, endPort: 65_535, protocol: "UDP" },
        ],
      },
    ]);
  });

  test("each call returns a fresh object", () => {
    expect(dnsEgressRule()).not.toBe(dnsEgressRule());
    expect(homeAssistantEgressRule()).not.toBe(homeAssistantEgressRule());
    expect(nsPeer("flags")).not.toBe(nsPeer("flags"));
  });
});
