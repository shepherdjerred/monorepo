import { beforeEach, expect, test } from "vitest";
import { App } from "cdk8s";
import { z } from "zod";
import { createAgentsChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/agents.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";

import { KUBERNETES_API_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";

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
      "ServiceAccount",
      "Role",
      "RoleBinding",
      "OnePasswordItem",
      "Deployment",
      "NetworkPolicy",
      "Service",
      "Ingress",
    ]),
  );
  expect(kinds).not.toContain("PersistentVolumeClaim");
  expect(kinds).not.toContain("ClusterRole");
  expect(resources).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "Role",
        metadata: expect.objectContaining({
          name: "agents-tailscale-state",
          namespace: "agents",
        }),
      }),
      expect.objectContaining({
        kind: "Deployment",
        spec: expect.objectContaining({
          replicas: 1,
          strategy: { type: "Recreate" },
          template: expect.objectContaining({
            spec: expect.objectContaining({
              serviceAccountName: "agents",
              automountServiceAccountToken: true,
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
                      name: "TRACKER_API_URL",
                      value: "http://tracker.tracker.svc.cluster.local:7351",
                    },
                    {
                      name: "TAILSCALE_SOCKS5_PROXY",
                      value: "127.0.0.1:1055",
                    },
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
                expect.objectContaining({
                  name: "tailscale",
                  securityContext: expect.objectContaining({
                    readOnlyRootFilesystem: true,
                  }),
                  env: expect.arrayContaining([
                    { name: "TS_USERSPACE", value: "true" },
                    { name: "TS_AUTH_ONCE", value: "true" },
                    { name: "TS_HOSTNAME", value: "agents-dispatcher" },
                    {
                      name: "TS_KUBE_SECRET",
                      value: "agents-dispatcher-ts-state",
                    },
                    { name: "TS_SOCKET", value: "/tmp/tailscaled.sock" },
                    { name: "TS_STATE_DIR", value: "/tmp/ts-state" },
                    { name: "TS_SOCKS5_SERVER", value: "127.0.0.1:1055" },
                    {
                      name: "TS_ADVERTISE_TAGS",
                      value: "tag:agents-dispatcher",
                    },
                    {
                      name: "TS_EXTRA_ARGS",
                      value:
                        "--advertise-tags=tag:agents-dispatcher --accept-routes=false",
                    },
                    { name: "TS_ENABLE_HEALTH_CHECK", value: "true" },
                    { name: "TS_LOCAL_ADDR_PORT", value: "0.0.0.0:9002" },
                    expect.objectContaining({
                      name: "TS_OAUTH_CLIENT_SECRET",
                      valueFrom: expect.objectContaining({
                        secretKeyRef: expect.objectContaining({
                          name: "tailscale-auth-key",
                          key: "client_secret",
                        }),
                      }),
                    }),
                    {
                      name: "TS_AUTHKEY",
                      value: [
                        "$(TS_OAUTH_CLIENT_",
                        "SECRET)",
                        "?ephemeral=false&preauthorized=true",
                      ].join(""),
                    },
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

test("admits only the Agents tailnet proxy, Prometheus, Hub, first-party services, and Temporal infra/repo workers", () => {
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
                {
                  namespaceSelector: {
                    matchLabels: { "kubernetes.io/metadata.name": "temporal" },
                  },
                  podSelector: { matchLabels: { component: "repo-worker" } },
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
            {
              to: [
                {
                  namespaceSelector: {
                    matchLabels: {
                      "kubernetes.io/metadata.name": "tracker",
                    },
                  },
                  podSelector: { matchLabels: { app: "tracker" } },
                },
              ],
              ports: [{ port: 7351, protocol: "TCP" }],
            },
            {
              to: KUBERNETES_API_ENDPOINT.cidrs.map((cidr) => ({
                ipBlock: { cidr },
              })),
              ports: [{ port: KUBERNETES_API_ENDPOINT.port, protocol: "TCP" }],
            },
            {
              to: [{ ipBlock: { cidr: "0.0.0.0/0" } }],
              ports: [{ port: 80, protocol: "TCP" }],
            },
            {
              to: [{ ipBlock: { cidr: "0.0.0.0/0" } }],
              ports: [{ protocol: "UDP" }],
            },
          ]),
        }),
      }),
    ]),
  );
});

test("only the dispatcher container receives the worker SSH key", () => {
  const Mounts = z.array(z.looseObject({ mountPath: z.string() }));
  const Container = z.looseObject({
    name: z.string(),
    env: z
      .array(z.looseObject({ name: z.string(), value: z.string().optional() }))
      .optional(),
    volumeMounts: Mounts.optional(),
  });
  const deployment = z
    .looseObject({
      spec: z.looseObject({
        template: z.looseObject({
          spec: z.looseObject({
            initContainers: z.array(Container),
            containers: z.array(Container),
          }),
        }),
      }),
    })
    .parse(
      createAgentsChart(new App(), true)
        .toJson()
        .find(
          (resource: unknown) => Manifest.parse(resource).kind === "Deployment",
        ),
    );
  const pod = deployment.spec.template.spec;
  const withKey = [...pod.initContainers, ...pod.containers].filter(
    ({ volumeMounts = [] }) =>
      volumeMounts.some(({ mountPath }) => mountPath.includes("worker-ssh")),
  );
  expect(withKey.map(({ name }) => name)).toEqual(["agents"]);

  const workers = z
    .array(
      z.looseObject({
        id: z.string(),
        machineId: z.string().optional(),
        port: z.number(),
        knownHostsFile: z.string(),
      }),
    )
    .parse(
      JSON.parse(
        withKey[0]?.env?.find(({ name }) => name === "HERDR_RUNTIME_WORKERS")
          ?.value ?? "null",
      ),
    );
  // Tailscale SSH owns port 22 on the Macs and refuses the tagged dispatcher.
  expect(workers.map(({ id, port }) => [id, port])).toEqual([
    ["karpathy", 2222],
    ["macbook", 2222],
    ["desktop", 22],
  ]);
  // Windows reports load under its computer name, not its tailnet name.
  expect(workers.map(({ machineId }) => machineId)).toEqual([
    undefined,
    undefined,
    "jerred-desktop",
  ]);
});

test("the gateway CA's signing key never reaches the namespace", () => {
  const manifests = JSON.stringify(createAgentsChart(new App(), true).toJson());
  expect(manifests).toContain("/items/llm-gateway-admin-token");
  expect(manifests).not.toContain("7kw3hhk64c5dwsmzgb2yf6usbi");
});
