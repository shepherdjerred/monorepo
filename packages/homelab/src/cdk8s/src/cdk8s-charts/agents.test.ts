import { beforeEach, expect, test } from "vitest";
import { App } from "cdk8s";
import { z } from "zod";
import { createAgentsChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/agents.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";

const Manifest = z.looseObject({ kind: z.string() });

beforeEach(resetProbeRegistry);

test("a prepared service renders only its activation marker", () => {
  const resources = createAgentsChart(new App(), false).toJson();
  expect(resources).toHaveLength(1);
  expect(resources[0]).toMatchObject({
    kind: "ConfigMap",
    data: { active: "false" },
  });
});

test("an activated service renders its PostgreSQL cluster, archive volume, migration init, and workload", () => {
  const resources = createAgentsChart(new App(), true).toJson();
  const kinds = z
    .array(Manifest)
    .parse(resources)
    .map((manifest) => manifest.kind);
  expect(kinds).toEqual(
    expect.arrayContaining([
      "Namespace",
      "postgresql",
      "OnePasswordItem",
      "PersistentVolumeClaim",
      "Deployment",
      "NetworkPolicy",
      "Service",
      "Ingress",
    ]),
  );
  expect(resources).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "PersistentVolumeClaim",
        metadata: expect.objectContaining({
          name: "agents-archive",
          labels: expect.objectContaining({ "velero.io/backup": "disabled" }),
        }),
        spec: expect.objectContaining({
          accessModes: ["ReadWriteOnce"],
          resources: { requests: { storage: "64Gi" } },
        }),
      }),
      expect.objectContaining({
        kind: "Deployment",
        spec: expect.objectContaining({
          replicas: 1,
          strategy: { type: "Recreate" },
          template: expect.objectContaining({
            spec: expect.objectContaining({
              automountServiceAccountToken: false,
              initContainers: [
                expect.objectContaining({
                  name: "prisma-migrate",
                  command: [
                    "bunx",
                    "--no-install",
                    "prisma",
                    "migrate",
                    "deploy",
                  ],
                  securityContext: expect.objectContaining({
                    readOnlyRootFilesystem: true,
                  }),
                }),
              ],
              containers: [
                expect.objectContaining({
                  name: "agents",
                  securityContext: expect.objectContaining({
                    readOnlyRootFilesystem: true,
                  }),
                  volumeMounts: expect.arrayContaining([
                    expect.objectContaining({ mountPath: "/archive" }),
                  ]),
                }),
              ],
            }),
          }),
        }),
      }),
    ]),
  );
});

test("admits only the Agents tailnet proxy, Prometheus, Hub, first-party services, and Temporal infra worker", () => {
  const resources = createAgentsChart(new App(), true).toJson();
  const metadata = z.object({
    kind: z.string(),
    metadata: z.object({ name: z.string() }),
  });
  const ingress = z
    .array(metadata)
    .parse(resources)
    .find(({ kind }) => kind === "Ingress");
  expect(ingress).toBeDefined();
  expect(resources).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "NetworkPolicy",
        metadata: expect.objectContaining({ name: "agents-app-netpol" }),
        spec: expect.objectContaining({
          ingress: expect.arrayContaining([
            {
              from: [
                {
                  namespaceSelector: {
                    matchLabels: { "kubernetes.io/metadata.name": "tailscale" },
                  },
                  podSelector: {
                    matchLabels: {
                      "tailscale.com/managed": "true",
                      "tailscale.com/parent-resource-type": "ingress",
                      "tailscale.com/parent-resource-ns": "agents",
                      "tailscale.com/parent-resource": ingress?.metadata.name,
                    },
                  },
                },
                {
                  namespaceSelector: {
                    matchLabels: {
                      "kubernetes.io/metadata.name": "alert-dashboard",
                    },
                  },
                  podSelector: { matchLabels: { app: "alert-dashboard" } },
                },
                {
                  namespaceSelector: {
                    matchLabels: {
                      "kubernetes.io/metadata.name": "tracker",
                    },
                  },
                  podSelector: { matchLabels: { app: "tracker" } },
                },
                {
                  namespaceSelector: {
                    matchLabels: {
                      "kubernetes.io/metadata.name": "artifacts",
                    },
                  },
                  podSelector: { matchLabels: { app: "artifacts" } },
                },
                {
                  namespaceSelector: {
                    matchLabels: {
                      "kubernetes.io/metadata.name": "delivery",
                    },
                  },
                  podSelector: { matchLabels: { app: "delivery" } },
                },
                {
                  namespaceSelector: {
                    matchLabels: { "kubernetes.io/metadata.name": "temporal" },
                  },
                  podSelector: { matchLabels: { component: "infra-worker" } },
                },
              ],
              ports: [{ port: 7460, protocol: "TCP" }],
            },
          ]),
        }),
      }),
    ]),
  );
});
