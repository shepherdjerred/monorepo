import { beforeEach, expect, test } from "vitest";
import { App } from "cdk8s";
import { z } from "zod";
import { createLlmGatewayChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/llm-gateway.ts";
import { LLM_GATEWAY_ACTIVE } from "@shepherdjerred/homelab/cdk8s/src/resources/llm-gateway/index.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";

const Manifest = z.looseObject({
  kind: z.string(),
  metadata: z.looseObject({ name: z.string().optional() }).optional(),
  spec: z.looseObject({}).optional(),
});

beforeEach(resetProbeRegistry);

test("a dormant chart renders only its activation marker", () => {
  const resources = createLlmGatewayChart(new App(), false).toJson();
  expect(resources).toHaveLength(1);
  expect(resources[0]).toMatchObject({
    kind: "ConfigMap",
    data: { active: "false" },
  });
});

test("an activated service renders HA workload, Postgres, 1Password secrets, CA mount, PDB, and network policy", () => {
  expect(LLM_GATEWAY_ACTIVE).toBe(true);
  const manifests = z
    .array(Manifest)
    .parse(createLlmGatewayChart(new App()).toJson());
  const kinds = manifests.map((manifest) => manifest.kind);
  expect(kinds).toEqual(
    expect.arrayContaining([
      "Namespace",
      "postgresql",
      "OnePasswordItem",
      "Deployment",
      "PodDisruptionBudget",
      "NetworkPolicy",
      "Service",
      "Ingress",
    ]),
  );

  const deployment = manifests.find((m) => m.kind === "Deployment");
  expect(deployment).toMatchObject({
    spec: {
      replicas: 2,
      template: {
        spec: {
          securityContext: {
            fsGroup: 1000,
            runAsNonRoot: true,
          },
          volumes: expect.arrayContaining([
            expect.objectContaining({
              name: "llm-gateway-ca",
              secret: expect.objectContaining({
                defaultMode: 0o440,
              }),
            }),
          ]),
          containers: [
            {
              ports: [
                { name: "http", containerPort: 7480 },
                { name: "proxy", containerPort: 8080 },
              ],
              volumeMounts: expect.arrayContaining([
                {
                  mountPath: "/etc/llm-gateway/ca",
                  name: "llm-gateway-ca",
                  readOnly: true,
                },
              ]),
              env: expect.arrayContaining([
                { name: "HOST", value: "0.0.0.0" },
                { name: "PORT", value: "7480" },
                { name: "PROXY_PORT", value: "8080" },
                {
                  name: "CATALOG_PATH",
                  value: "/etc/llm-gateway/catalog.json",
                },
                {
                  name: "CA_CERT_PATH",
                  value: "/etc/llm-gateway/ca/ca.pem",
                },
                {
                  name: "CA_KEY_PATH",
                  value: "/etc/llm-gateway/ca/ca-key.pem",
                },
                {
                  name: "OTEL_EXPORTER_OTLP_ENDPOINT",
                  value:
                    "http://alloy-gateway.alloy-gateway.svc.cluster.local:4318",
                },
                {
                  name: "SEAWEEDFS_ENDPOINT",
                  value: "http://seaweedfs-s3.seaweedfs.svc.cluster.local:8333",
                },
                { name: "SEAWEEDFS_BUCKET", value: "llm-archive" },
                { name: "OTEL_SERVICE_NAME", value: "llm-gateway" },
              ]),
            },
          ],
        },
      },
    },
  });

  const pdb = manifests.find((m) => m.kind === "PodDisruptionBudget");
  expect(pdb).toMatchObject({
    spec: {
      minAvailable: 1,
      selector: { matchLabels: { app: "llm-gateway" } },
    },
  });

  const gatewayService = manifests.find(
    (m) => m.kind === "Service" && m.metadata?.name === "llm-gateway",
  );
  expect(gatewayService).toMatchObject({
    spec: {
      ports: [{ name: "http", port: 7480 }],
    },
  });

  const proxyService = manifests.find(
    (m) => m.kind === "Service" && m.metadata?.name === "llm-proxy",
  );
  expect(proxyService).toMatchObject({
    metadata: {
      annotations: { "tailscale.com/hostname": "llm-proxy" },
    },
    spec: {
      type: "LoadBalancer",
      loadBalancerClass: "tailscale",
      selector: { app: "llm-gateway" },
      ports: [{ name: "proxy", port: 8080, targetPort: 8080, protocol: "TCP" }],
    },
  });

  const netpol = manifests.find(
    (m) =>
      m.kind === "NetworkPolicy" &&
      m.metadata?.name === "llm-gateway-app-netpol",
  );
  expect(netpol).toMatchObject({
    spec: {
      policyTypes: ["Ingress", "Egress"],
      ingress: [
        {
          from: expect.arrayContaining([
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "tailscale" },
              },
            },
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "agents" },
              },
            },
            {
              namespaceSelector: {
                matchLabels: {
                  "kubernetes.io/metadata.name": "alert-dashboard",
                },
              },
            },
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "storm-brain" },
              },
            },
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "tasknotes" },
              },
            },
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "media" },
              },
            },
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "scout-prod" },
              },
            },
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "scout-beta" },
              },
            },
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "temporal" },
              },
            },
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "torrents" },
              },
            },
          ]),
          ports: [{ port: 7480, protocol: "TCP" }],
        },
        {
          from: [
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "tailscale" },
              },
            },
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "temporal" },
              },
              podSelector: { matchLabels: { component: "agent-worker" } },
            },
          ],
          ports: [{ port: 8080, protocol: "TCP" }],
        },
      ],
    },
  });
});

test("the gateway server receives its dedicated Gemini key", () => {
  const manifests = z
    .array(Manifest)
    .parse(createLlmGatewayChart(new App()).toJson());
  const geminiSecretName = "llm-gemini-llm-gateway-prod";
  const geminiItems = manifests.filter(
    (m) =>
      m.kind === "OnePasswordItem" && m.metadata?.name === geminiSecretName,
  );
  expect(geminiItems).toHaveLength(1);
  expect(geminiItems[0]).toMatchObject({
    metadata: { namespace: "llm-gateway" },
    spec: {
      itemPath: expect.stringMatching(/\/items\/llm-gemini-llm-gateway-prod$/u),
    },
  });
  expect(manifests.find((m) => m.kind === "Deployment")).toMatchObject({
    spec: {
      template: {
        spec: {
          containers: [
            {
              env: expect.arrayContaining([
                {
                  name: "GEMINI_API_KEY",
                  valueFrom: {
                    secretKeyRef: {
                      name: geminiSecretName,
                      key: "GEMINI_API_KEY",
                    },
                  },
                },
              ]),
            },
          ],
        },
      },
    },
  });
});

test("each gateway token comes from an item of its own", () => {
  const manifests = z
    .array(Manifest)
    .parse(createLlmGatewayChart(new App()).toJson());
  const itemPaths = new Map(
    manifests
      .filter((m) => m.kind === "OnePasswordItem")
      .map((m) => [m.metadata?.name, m.spec?.["itemPath"]]),
  );
  const { env } = z
    .object({
      env: z.array(
        z.looseObject({
          name: z.string(),
          valueFrom: z
            .looseObject({
              secretKeyRef: z.looseObject({ name: z.string() }).optional(),
            })
            .optional(),
        }),
      ),
    })
    .parse(
      z
        .looseObject({
          template: z.looseObject({
            spec: z.looseObject({ containers: z.array(z.unknown()) }),
          }),
        })
        .parse(manifests.find((m) => m.kind === "Deployment")?.spec).template
        .spec.containers[0],
    );
  const itemOf = (name: string) =>
    itemPaths.get(
      env.find((entry) => entry.name === name)?.valueFrom?.secretKeyRef?.name,
    );
  const items = [
    itemOf("ADMIN_TOKEN"),
    itemOf("LLM_GATEWAY_BATCH_RECONCILE_TOKEN"),
    itemOf("LLM_GATEWAY_BILLING_INGEST_TOKEN"),
  ];
  expect(items).toEqual([
    expect.stringMatching(/\/llm-gateway-admin-token$/u),
    expect.stringMatching(/\/llm-gateway-batch-reconciliation$/u),
    expect.stringMatching(/\/llm-gateway-billing-ingest$/u),
  ]);
});
