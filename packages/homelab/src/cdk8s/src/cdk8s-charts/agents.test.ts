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

test("an activated service renders its PostgreSQL cluster, migration init, and workload", () => {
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
      "Deployment",
      "NetworkPolicy",
      "Service",
      "Ingress",
    ]),
  );
  expect(kinds).not.toContain("PersistentVolumeClaim");
  expect(resources).toEqual(
    expect.arrayContaining([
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
                  env: expect.arrayContaining([
                    {
                      name: "LLM_GATEWAY_ADMIN_URL",
                      value:
                        "http://llm-gateway.llm-gateway.svc.cluster.local:7480",
                    },
                    expect.objectContaining({
                      name: "LLM_GATEWAY_ADMIN_TOKEN",
                      valueFrom: expect.objectContaining({
                        secretKeyRef: expect.objectContaining({
                          key: "ADMIN_TOKEN",
                        }),
                      }),
                    }),
                    {
                      name: "S3_ENDPOINT",
                      value:
                        "http://seaweedfs-s3.seaweedfs.svc.cluster.local:8333",
                    },
                    { name: "LLM_ARCHIVE_S3_BUCKET", value: "llm-archive" },
                    expect.objectContaining({
                      name: "AWS_ACCESS_KEY_ID",
                      valueFrom: expect.objectContaining({
                        secretKeyRef: expect.objectContaining({
                          key: "SEAWEEDFS_ACCESS_KEY_ID",
                        }),
                      }),
                    }),
                    expect.objectContaining({
                      name: "AWS_SECRET_ACCESS_KEY",
                      valueFrom: expect.objectContaining({
                        secretKeyRef: expect.objectContaining({
                          key: "SEAWEEDFS_SECRET_ACCESS_KEY",
                        }),
                      }),
                    }),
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
                    matchLabels: { "kubernetes.io/metadata.name": "temporal" },
                  },
                  podSelector: { matchLabels: { component: "infra-worker" } },
                },
              ],
              ports: [{ port: 7460, protocol: "TCP" }],
            },
          ]),
          egress: expect.arrayContaining([
            {
              to: [
                expect.objectContaining({
                  namespaceSelector: {
                    matchLabels: {
                      "kubernetes.io/metadata.name": "seaweedfs",
                    },
                  },
                }),
              ],
              ports: [{ port: 8333, protocol: "TCP" }],
            },
            {
              to: [
                {
                  namespaceSelector: {
                    matchLabels: {
                      "kubernetes.io/metadata.name": "llm-gateway",
                    },
                  },
                },
              ],
              ports: [{ port: 7480, protocol: "TCP" }],
            },
          ]),
        }),
      }),
    ]),
  );
});

test("the gateway CA's signing key never reaches the namespace", () => {
  const manifests = JSON.stringify(createAgentsChart(new App(), true).toJson());
  expect(manifests).toContain("/items/llm-gateway-admin-token");
  expect(manifests).not.toContain("7kw3hhk64c5dwsmzgb2yf6usbi");
});
