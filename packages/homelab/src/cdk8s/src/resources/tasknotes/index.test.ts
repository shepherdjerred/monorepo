import { beforeEach, describe, expect, it } from "vitest";
import { App, Chart } from "cdk8s";
import { z } from "zod";
import {
  blackboxExporterPeer,
  prometheusServerPeer,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";
import { createTasknotesDeployment } from "./index.ts";

const TasknotesIngressPolicySchema = z.object({
  kind: z.literal("NetworkPolicy"),
  metadata: z.object({ name: z.literal("tasknotes-ingress-netpol") }),
  spec: z.object({
    ingress: z.array(z.record(z.string(), z.unknown())),
  }),
});

describe("createTasknotesDeployment", () => {
  beforeEach(() => {
    resetProbeRegistry();
  });

  it("allows both Prometheus server scrapes and blackbox-exporter probes on port 3000", () => {
    const chart = new Chart(new App(), "tasknotes", { namespace: "tasknotes" });
    createTasknotesDeployment(chart);

    const parsedPolicies = z
      .array(z.unknown())
      .parse(chart.toJson())
      .flatMap((manifest) => {
        const res = TasknotesIngressPolicySchema.safeParse(manifest);
        return res.success ? [res.data] : [];
      });

    expect(parsedPolicies).toHaveLength(1);
    const ingressRules = parsedPolicies[0]?.spec.ingress ?? [];

    expect(ingressRules).toContainEqual({
      from: [prometheusServerPeer()],
      ports: [{ port: 3000, protocol: "TCP" }],
    });
    expect(ingressRules).toContainEqual({
      from: [blackboxExporterPeer()],
      ports: [{ port: 3000, protocol: "TCP" }],
    });
  });
});
