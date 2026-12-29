import { beforeEach, expect, test } from "vitest";
import { App } from "cdk8s";
import { z } from "zod";
import { createFlagsChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/flags.ts";
import { ERRORS_INGEST_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import { buildPostgresUrlExpr } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import { KUBERNETES_API_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";
import { FLAGS_TAILSCALE_INGRESS } from "@shepherdjerred/homelab/cdk8s/src/resources/flags/ingress.ts";

const Manifest = z.looseObject({
  kind: z.string(),
  metadata: z.looseObject({
    name: z.string(),
    namespace: z.string().optional(),
  }),
});

const EnvEntrySchema = z.looseObject({
  name: z.string(),
  value: z.string().optional(),
  valueFrom: z
    .looseObject({
      secretKeyRef: z.looseObject({ name: z.string() }).optional(),
    })
    .optional(),
});

const FlagsContainerSchema = z.looseObject({
  name: z.string(),
  command: z.array(z.string()).optional(),
  env: z.array(EnvEntrySchema),
  volumeMounts: z
    .array(
      z.looseObject({
        mountPath: z.string(),
        readOnly: z.boolean().optional(),
      }),
    )
    .optional(),
});

const FlagsDeploymentSpecSchema = z.looseObject({
  spec: z.looseObject({
    template: z.looseObject({
      spec: z.looseObject({
        initContainers: z.array(FlagsContainerSchema),
        containers: z.array(FlagsContainerSchema),
      }),
    }),
  }),
});

function assertFlagsDatabaseWiring(
  container: z.infer<typeof FlagsContainerSchema>,
): void {
  const envByName = new Map(container.env.map((entry) => [entry.name, entry]));
  const orderedNames = container.env.map((entry) => entry.name);
  const urlIndex = orderedNames.indexOf("DATABASE_URL");
  expect(orderedNames.indexOf("DB_USER")).toBeGreaterThanOrEqual(0);
  expect(orderedNames.indexOf("DB_USER")).toBeLessThan(urlIndex);
  expect(orderedNames.indexOf("DB_PASSWORD")).toBeLessThan(urlIndex);
  expect(envByName.get("DATABASE_URL")?.value).toBe(
    buildPostgresUrlExpr("flags-postgresql:5432", "flags_db"),
  );
  const expectedSecret =
    "flags.flags-postgresql.credentials.postgresql.acid.zalan.do";
  expect(envByName.get("DB_USER")?.valueFrom?.secretKeyRef?.name).toBe(
    expectedSecret,
  );
  expect(envByName.get("DB_PASSWORD")?.valueFrom?.secretKeyRef?.name).toBe(
    expectedSecret,
  );
  expect(
    container.volumeMounts?.find(
      (mount) => mount.mountPath === "/var/lib/flags",
    ),
  ).toMatchObject({ mountPath: "/var/lib/flags", readOnly: true });
}

beforeEach(resetProbeRegistry);

test("a prepared service renders only its activation marker", () => {
  const resources = createFlagsChart(new App(), false).toJson();
  expect(resources).toHaveLength(1);
  expect(resources[0]).toMatchObject({
    kind: "ConfigMap",
    data: { active: "false" },
  });
});

test("an activated service renders its workload and evaluation port", () => {
  const manifests = z
    .array(Manifest)
    .parse(createFlagsChart(new App()).toJson());
  const kinds = manifests.map((manifest) => manifest.kind);
  expect(kinds).toEqual(
    expect.arrayContaining([
      "Namespace",
      "Deployment",
      "OnePasswordItem",
      "NetworkPolicy",
      "Service",
      "ServiceAccount",
      "Role",
      "RoleBinding",
      "Ingress",
      "PersistentVolumeClaim",
      "postgresql",
    ]),
  );

  const authItem = manifests.find(
    (manifest) => manifest.kind === "OnePasswordItem",
  );
  expect(authItem).toMatchObject({
    metadata: { name: "flags-auth" },
  });

  const deployment = manifests.find(
    (manifest) => manifest.kind === "Deployment",
  );
  expect(deployment).toMatchObject({
    spec: {
      strategy: {
        type: "RollingUpdate",
        rollingUpdate: { maxSurge: 1, maxUnavailable: 0 },
      },
      template: {
        spec: {
          terminationGracePeriodSeconds: 45,
          automountServiceAccountToken: false,
          serviceAccountName: "flags-ingress-observer",
          securityContext: { fsGroup: 1000 },
          volumes: expect.arrayContaining([
            {
              name: "ingress-observer",
              projected: {
                defaultMode: 0o440,
                sources: [
                  {
                    serviceAccountToken: {
                      path: "token",
                      expirationSeconds: 600,
                    },
                  },
                  {
                    configMap: {
                      name: "kube-root-ca.crt",
                      items: [{ key: "ca.crt", path: "ca.crt" }],
                    },
                  },
                ],
              },
            },
          ]),
          containers: [
            {
              name: "flags",
              ports: [
                { name: "http", containerPort: 7360 },
                { name: "eval", containerPort: 7361 },
              ],
              livenessProbe: { httpGet: { path: "/healthz", port: 7360 } },
              readinessProbe: { httpGet: { path: "/readyz", port: 7361 } },
              volumeMounts: expect.arrayContaining([
                {
                  name: "ingress-observer",
                  mountPath: FLAGS_TAILSCALE_INGRESS.directory,
                  readOnly: true,
                },
              ]),
              env: expect.arrayContaining([
                { name: "PORT", value: "7360" },
                { name: "FLAGS_EVALUATION_PORT", value: "7361" },
                {
                  name: "FLAGS_POD_NAME",
                  valueFrom: {
                    fieldRef: { fieldPath: "metadata.name" },
                  },
                },
                {
                  name: "FLAGS_PUBLIC_ORIGIN",
                  value: "https://flags.tailnet-1a49.ts.net",
                },
                {
                  name: "FLAGS_OPERATOR_LOGINS",
                  value: "shepherdjerred@gmail.com",
                },
                {
                  name: "FLAGS_INGRESS_IDENTITY_DIR",
                  value: FLAGS_TAILSCALE_INGRESS.directory,
                },
                {
                  name: "FLAGS_MACHINE_TOKEN",
                  valueFrom: {
                    secretKeyRef: {
                      name: "flags-auth",
                      key: "FLAGS_MACHINE_TOKEN",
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
  expect(JSON.stringify(deployment)).not.toContain("FLAGS_TRUSTED_PROXIES");
  expect(manifests.map((manifest) => manifest.kind)).not.toContain(
    "PodDisruptionBudget",
  );
  expect(JSON.stringify(deployment)).not.toContain("FLAGS_DATABASE_PATH");

  const parsedDeployment = FlagsDeploymentSpecSchema.parse(deployment);
  const pod = parsedDeployment.spec.template.spec;
  expect(pod.initContainers.map((container) => container.name)).toEqual([
    "prisma-migrate",
    "sqlite-import",
  ]);
  expect(pod.initContainers[0]?.command).toEqual([
    "bunx",
    "--no-install",
    "prisma",
    "migrate",
    "deploy",
  ]);
  expect(pod.initContainers[1]?.command).toEqual([
    "bun",
    "src/migration/import-sqlite.ts",
    "--from",
    "/var/lib/flags/flags.sqlite",
    "--cutover",
  ]);
  for (const container of [...pod.initContainers, ...pod.containers]) {
    assertFlagsDatabaseWiring(container);
  }

  const postgres = manifests.find(
    (manifest) =>
      manifest.kind === "postgresql" &&
      manifest.metadata.name === "flags-postgresql",
  );
  expect(postgres).toMatchObject({
    spec: {
      volume: { size: "32Gi", storageClass: "zfs-ssd-lz4" },
    },
  });
  expect(
    manifests.some(
      (manifest) =>
        manifest.kind === "NetworkPolicy" &&
        manifest.metadata.name === "flags-pg-netpol",
    ),
  ).toBe(true);

  const service = manifests.find((manifest) => manifest.kind === "Service");
  expect(service).toMatchObject({
    metadata: { name: "flags" },
    spec: {
      ports: [
        { name: "http", port: 7360 },
        { name: "eval", port: 7361 },
      ],
    },
  });

  const ingress = manifests.find((manifest) => manifest.kind === "Ingress");
  expect(ingress).toMatchObject({
    metadata: {
      name: FLAGS_TAILSCALE_INGRESS.name,
      namespace: FLAGS_TAILSCALE_INGRESS.namespace,
    },
    spec: {
      defaultBackend: {
        service: { name: "flags", port: { number: 7360 } },
      },
    },
  });
});

test("an activated service scopes network policy ingress and egress", () => {
  const manifests = z
    .array(Manifest)
    .parse(createFlagsChart(new App()).toJson());
  const netpol = manifests.find(
    (manifest) =>
      manifest.kind === "NetworkPolicy" &&
      manifest.metadata.name === "flags-app-netpol",
  );
  expect(netpol).toMatchObject({
    spec: {
      egress: [
        {
          ports: [
            { port: 53, protocol: "UDP" },
            { port: 53, protocol: "TCP" },
          ],
        },
        {
          to: KUBERNETES_API_ENDPOINT.cidrs.map((cidr) => ({
            ipBlock: { cidr },
          })),
          ports: [{ port: KUBERNETES_API_ENDPOINT.port, protocol: "TCP" }],
        },
        {
          to: [
            {
              podSelector: {
                matchLabels: {
                  "cluster-name": "flags-postgresql",
                },
              },
            },
          ],
          ports: [{ port: 5432, protocol: "TCP" }],
        },
        {
          to: [
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "errors" },
              },
              podSelector: { matchLabels: { app: "errors" } },
            },
          ],
          ports: [{ port: ERRORS_INGEST_ENDPOINT.port, protocol: "TCP" }],
        },
        {
          to: [
            {
              namespaceSelector: {
                matchLabels: {
                  "kubernetes.io/metadata.name": "alloy-gateway",
                },
              },
            },
          ],
          ports: [{ port: 4318, protocol: "TCP" }],
        },
      ],
      ingress: [
        {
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
          ports: [{ port: 7360, protocol: "TCP" }],
        },
        {
          from: [
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "prometheus" },
              },
              podSelector: {
                matchLabels: {
                  "app.kubernetes.io/name": "prometheus-blackbox-exporter",
                  "app.kubernetes.io/instance":
                    "prometheus-prometheus-blackbox-exporter",
                },
              },
            },
          ],
          ports: [{ port: 7360, protocol: "TCP" }],
        },
        {
          from: [
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "tailscale" },
              },
              podSelector: {
                matchLabels: FLAGS_TAILSCALE_INGRESS.parentLabels,
              },
            },
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "temporal" },
              },
              podSelector: { matchLabels: { component: "repo-worker" } },
            },
          ],
          ports: [{ port: 7360, protocol: "TCP" }],
        },
        {
          ports: [{ port: 7361, protocol: "TCP" }],
          from: [
            ...[
              "arcade",
              "delivery",
              "starlight-karma-bot-beta",
              "starlight-karma-bot-prod",
              "scout-beta",
              "scout-prod",
              "temporal",
              "alert-dashboard",
              "media",
              "storm-brain",
              "storm-forum",
              "storm-forum-beta",
              "storm-stats",
              "minecraft-tsmc",
              "woodpecker-ci",
              "woodpecker",
              "tracker",
              "golink",
              "mail",
              "feeds",
              "errors",
              "artifacts",
              "analytics",
              "experiments",
              "tasknotes",
              "test-engine",
              "orange",
              "browser",
              "charts",
              "finance",
            ].map((namespace) => ({
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": namespace },
              },
            })),
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "storm-account" },
              },
              podSelector: { matchLabels: { app: "storm-account" } },
            },
          ],
        },
      ],
    },
  });
});

test("the pod's drain may list its own Service's EndpointSlices and nothing more", () => {
  const manifests = z
    .array(Manifest)
    .parse(createFlagsChart(new App()).toJson());
  const role = manifests.find(
    (manifest) =>
      manifest.kind === "Role" &&
      manifest.metadata.name === "flags-drain-observer",
  );
  expect(role).toEqual({
    apiVersion: "rbac.authorization.k8s.io/v1",
    kind: "Role",
    metadata: { name: "flags-drain-observer", namespace: "flags" },
    rules: [
      {
        apiGroups: ["discovery.k8s.io"],
        resources: ["endpointslices"],
        verbs: ["list"],
      },
    ],
  });
  const binding = manifests.find(
    (manifest) =>
      manifest.kind === "RoleBinding" &&
      manifest.metadata.name === "flags-drain-observer",
  );
  expect(binding).toMatchObject({
    metadata: { namespace: "flags" },
    roleRef: { kind: "Role", name: "flags-drain-observer" },
    subjects: [
      {
        kind: "ServiceAccount",
        name: "flags-ingress-observer",
        namespace: "flags",
      },
    ],
  });
});
