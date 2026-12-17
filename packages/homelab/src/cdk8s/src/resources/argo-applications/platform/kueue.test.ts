import { Testing } from "cdk8s";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { createKueueNetworkPolicy } from "./kueue.ts";

const KueuePolicySchema = z.object({
  kind: z.literal("NetworkPolicy"),
  metadata: z.object({
    name: z.literal("kueue-system-netpol"),
    namespace: z.literal("kueue-system"),
  }),
  spec: z.object({
    podSelector: z.object({}),
    policyTypes: z.array(z.string()),
    ingress: z.array(z.unknown()),
    egress: z.array(z.unknown()),
  }),
});

describe("kueue-system-netpol", () => {
  test("allows Prometheus scrapes on both controller metrics (8443) and visibility server (8082)", () => {
    const chart = Testing.chart();
    createKueueNetworkPolicy(chart);
    const policy = Testing.synth(chart).flatMap((manifest) => {
      const parsed = KueuePolicySchema.safeParse(manifest);
      return parsed.success ? [parsed.data] : [];
    })[0];

    expect(policy).toBeDefined();
    expect(policy?.spec.policyTypes).toEqual(["Ingress", "Egress"]);
    expect(policy?.spec.ingress).toContainEqual({
      from: [
        {
          namespaceSelector: {
            matchLabels: { "kubernetes.io/metadata.name": "prometheus" },
          },
          podSelector: {
            matchLabels: {
              "app.kubernetes.io/name": "prometheus",
              "app.kubernetes.io/instance":
                "prometheus-kube-prometheus-prometheus",
            },
          },
        },
      ],
      ports: [
        { port: 8443, protocol: "TCP" },
        { port: 8082, protocol: "TCP" },
      ],
    });
  });
});
