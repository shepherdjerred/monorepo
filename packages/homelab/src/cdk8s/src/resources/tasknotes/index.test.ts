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

const TasknotesDeploymentSchema = z.object({
  kind: z.literal("Deployment"),
  spec: z.object({
    template: z.object({
      spec: z.object({
        containers: z.array(
          z.object({
            readinessProbe: z.object({
              httpGet: z.object({ path: z.string() }),
            }),
            livenessProbe: z.object({
              httpGet: z.object({ path: z.string() }),
            }),
          }),
        ),
      }),
    }),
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

  it("gates readiness on /readyz, which checks the database, while liveness never does", () => {
    const chart = new Chart(new App(), "tasknotes", { namespace: "tasknotes" });
    createTasknotesDeployment(chart);

    const deployments = z
      .array(z.unknown())
      .parse(chart.toJson())
      .flatMap((manifest) => {
        const res = TasknotesDeploymentSchema.safeParse(manifest);
        return res.success ? [res.data] : [];
      });

    expect(deployments).toHaveLength(1);
    const container = deployments[0]?.spec.template.spec.containers[0];
    expect(container?.readinessProbe.httpGet.path).toBe("/readyz");
    expect(container?.livenessProbe.httpGet.path).toBe("/api/health");
  });
});
