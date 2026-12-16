import { describe, expect, it } from "vitest";
import { App, Chart } from "cdk8s";
import { z } from "zod";
import { PROD_NODE_INTERNAL_IP } from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import { createPrometheusNetworkPolicies } from "./prometheus-network-policies.ts";

const BlackboxPolicySchema = z.object({
  kind: z.literal("NetworkPolicy"),
  metadata: z.object({ name: z.literal("blackbox-exporter-netpol") }),
  spec: z.object({
    egress: z.array(z.record(z.string(), z.unknown())),
  }),
});

describe("createPrometheusNetworkPolicies", () => {
  it("allows blackbox-exporter egress to hostNetwork services (Home Assistant 8123 and Scrypted 11080) on torvalds", () => {
    const app = new App();
    const chart = new Chart(app, "prometheus-test", {
      namespace: "prometheus",
    });
    createPrometheusNetworkPolicies(chart);

    const blackbox = z
      .array(z.unknown())
      .parse(chart.toJson())
      .map((item) => BlackboxPolicySchema.safeParse(item))
      .find((result) => result.success)?.data;

    expect(blackbox).toBeDefined();
    expect(blackbox?.spec.egress).toContainEqual({
      to: [{ ipBlock: { cidr: `${PROD_NODE_INTERNAL_IP}/32` } }],
      ports: [{ port: 8123, protocol: "TCP" }],
    });
    expect(blackbox?.spec.egress).toContainEqual({
      to: [{ ipBlock: { cidr: `${PROD_NODE_INTERNAL_IP}/32` } }],
      ports: [{ port: 11_080, protocol: "TCP" }],
    });
  });
});
