import { describe, expect, test } from "vitest";
import { App, Chart } from "cdk8s";
import { Secret, ServiceAccount, Volume } from "cdk8s-plus-31";
import { z } from "zod";
import {
  findTemporalResource,
  findTemporalWorkerContainer,
  synthesizeTemporalResources,
} from "@shepherdjerred/homelab/cdk8s/src/temporal-test-resources.ts";
import { ContainerEnvSchema } from "@shepherdjerred/homelab/cdk8s/src/testing/container-env-schema.ts";
import { createTemporalOperationsWorkers } from "./workers/operations-workers.ts";
import { createTemporalWorkerNetworkPolicies } from "./workers/worker-network-policies.ts";

function resources() {
  return synthesizeTemporalResources(".test-synth-temporal-service-boundary");
}

test("only the Temporal infra and repo workers get Agents access when enabled, and only infra gets Delivery", () => {
  const chart = new Chart(new App(), "temporal", {
    namespace: "temporal",
    disableResourceNameHashes: true,
  });
  const secret = Secret.fromSecretName(
    chart,
    "fixture-secret",
    "fixture-secret",
  );
  const volume = (name: string) => Volume.fromEmptyDir(chart, name, name);
  createTemporalOperationsWorkers(
    chart,
    {
      serverServiceName: "temporal-fixture",
      secret,
      flagsAuthSecret: secret,
      feedsAuthSecret: secret,
      orangeAuthSecret: secret,
      analyticsAuthSecret: secret,
      googleWebInsightsSecret: secret,
      bingWebmasterSecret: secret,
      cloudflareWebInsightsSecret: secret,
      backblazeInventorySecret: secret,
      appleAscSecret: secret,
      stormDiscordSecret: secret,
      ciGithubSecret: secret,
      testEngineIngestSecret: secret,
      irisBackupSecret: secret,
      infraServiceAccount: new ServiceAccount(chart, "fixture-service-account"),
      homelabAuditEnvironment: {},
      talosConfigVolume: volume("fixture-talos"),
      ddnsApiTokenVolume: volume("fixture-ddns"),
      gitBackupTokenVolume: volume("fixture-git-backup"),
      gitMirrorCacheVolume: volume("fixture-mirror"),
      billingSecret: secret,
      billingAntiCaptchaSecret: secret,
      billingAirVpnSecret: secret,
    },
    true,
  );
  createTemporalWorkerNetworkPolicies(chart, true);
  const manifests = chart.toJson();
  const deployments = z
    .array(
      z.object({
        metadata: z.object({ name: z.string() }),
        spec: z.object({
          template: z.object({
            spec: z.object({
              containers: z.array(z.object({ env: ContainerEnvSchema })),
            }),
          }),
        }),
      }),
    )
    .parse(manifests.filter((resource) => resource.kind === "Deployment"));
  const consumers = deployments.filter(({ spec }) =>
    spec.template.spec.containers.some(({ env }) =>
      env.some(({ name }) => name.startsWith("AGENTS_")),
    ),
  );
  expect(consumers.map(({ metadata }) => metadata.name)).toEqual([
    "temporal-temporal-infra-worker",
    "temporal-temporal-repo-worker",
  ]);
  expect(consumers[0]?.spec.template.spec.containers[0]?.env).toEqual(
    expect.arrayContaining([
      {
        name: "AGENTS_API_URL",
        value: "http://agents.agents.svc.cluster.local:7460",
      },
      {
        name: "AGENTS_SCHEDULER_TOKEN",
        valueFrom: {
          secretKeyRef: {
            name: "fixture-secret",
            key: "AGENTS_SCHEDULER_TOKEN",
          },
        },
      },
      {
        name: "DELIVERY_API_URL",
        value: "http://delivery.delivery.svc.cluster.local:7353",
      },
      {
        name: "DELIVERY_READ_TOKEN",
        valueFrom: {
          secretKeyRef: {
            name: "fixture-secret",
            key: "DELIVERY_READ_TOKEN",
          },
        },
      },
    ]),
  );
  const repoEnv = consumers[1]?.spec.template.spec.containers[0]?.env ?? [];
  expect(repoEnv).toEqual(
    expect.arrayContaining([
      {
        name: "AGENTS_API_URL",
        value: "http://agents.agents.svc.cluster.local:7460",
      },
      {
        name: "AGENTS_SCHEDULER_TOKEN",
        valueFrom: {
          secretKeyRef: {
            name: "fixture-secret",
            key: "AGENTS_SCHEDULER_TOKEN",
          },
        },
      },
    ]),
  );
  expect(repoEnv.some(({ name }) => name.startsWith("DELIVERY_"))).toBe(false);
  expect(manifests).toContainEqual(
    expect.objectContaining({
      kind: "NetworkPolicy",
      metadata: expect.objectContaining({
        name: "temporal-repo-agents-netpol",
      }),
      spec: expect.objectContaining({
        podSelector: { matchLabels: { component: "repo-worker" } },
        egress: [
          {
            to: [
              {
                namespaceSelector: {
                  matchLabels: {
                    "kubernetes.io/metadata.name": "agents",
                  },
                },
                podSelector: { matchLabels: { app: "agents" } },
              },
            ],
            ports: [{ port: 7460, protocol: "TCP" }],
          },
        ],
      }),
    }),
  );
  expect(manifests).toContainEqual(
    expect.objectContaining({
      kind: "NetworkPolicy",
      metadata: expect.objectContaining({ name: "temporal-infra-api-netpol" }),
      spec: expect.objectContaining({
        podSelector: { matchLabels: { component: "infra-worker" } },
        egress: expect.arrayContaining([
          {
            to: [
              {
                namespaceSelector: {
                  matchLabels: {
                    "kubernetes.io/metadata.name": "agents",
                  },
                },
                podSelector: { matchLabels: { app: "agents" } },
              },
            ],
            ports: [{ port: 7460, protocol: "TCP" }],
          },
          {
            to: [
              {
                namespaceSelector: {
                  matchLabels: {
                    "kubernetes.io/metadata.name": "delivery",
                  },
                },
                podSelector: { matchLabels: { app: "delivery" } },
              },
            ],
            ports: [{ port: 7353, protocol: "TCP" }],
          },
        ]),
      }),
    }),
  );
});

const backblazeInventoryEnv = [
  [
    "BACKBLAZE_INVENTORY_KEY_ID",
    "temporal-backblaze-inventory",
    "B2_ACCESS_KEY_ID",
  ],
  [
    "BACKBLAZE_INVENTORY_KEY",
    "temporal-backblaze-inventory",
    "B2_SECRET_ACCESS_KEY",
  ],
] as const;

describe("Temporal internal service boundary", () => {
  test("keeps the home worker on TLS through its permitted HTTPS egress", () => {
    const synthesized = resources();
    const { container } = findTemporalWorkerContainer(
      synthesized,
      "temporal-temporal-home-worker",
    );
    const endpoint = container.env.find(
      (variable) => variable.name === "HA_URL",
    );
    expect(endpoint?.value).toBe("https://homeassistant.tailnet-1a49.ts.net");
    expect(endpoint?.valueFrom).toBeUndefined();
    expect(
      findTemporalResource(
        synthesized,
        "NetworkPolicy",
        "temporal-home-worker-netpol",
      ).spec,
    ).toMatchObject({
      podSelector: { matchLabels: { component: "home-worker" } },
      egress: expect.arrayContaining([
        { ports: [{ port: 443, protocol: "TCP" }] },
      ]),
    });
  });

  test("permits cluster S3 only for its seven additional consuming roles", () => {
    const synthesized = resources();
    const components = [
      "reports-worker",
      "repo-worker",
      "scout-worker",
      "discord-archive-worker",
      "glitter-context-worker",
      "infra-worker",
      "finance-worker",
    ];
    // The infra worker mounts its service-account token, so it is read
    // directly rather than through the token-less worker helper.
    for (const component of components.filter((c) => c !== "infra-worker")) {
      const { container } = findTemporalWorkerContainer(
        synthesized,
        `temporal-temporal-${component}`,
      );
      const endpointKey =
        component.startsWith("glitter-") ||
        component.startsWith("discord-archive-")
          ? "DISCORD_ARCHIVE_S3_ENDPOINT"
          : "S3_ENDPOINT";
      expect(
        container.env.find((variable) => variable.name === endpointKey)?.value,
      ).toMatch(/:8333$/u);
    }
    const infra = z
      .object({
        template: z.object({
          spec: z.object({
            containers: z.array(
              z.object({
                env: ContainerEnvSchema,
              }),
            ),
          }),
        }),
      })
      .parse(
        findTemporalResource(
          synthesized,
          "Deployment",
          "temporal-temporal-infra-worker",
        ).spec,
      );
    const infraEnv = infra.template.spec.containers[0]?.env ?? [];
    expect(
      infraEnv.find((variable) => variable.name === "RWF_ARCHIVE_S3_ENDPOINT")
        ?.value,
    ).toMatch(/:8333$/u);
    expect(
      infraEnv.find((variable) => variable.name === "RWF_ARCHIVE_S3_BUCKET")
        ?.value,
    ).toBe("the-storm-rwf-recordings");
    for (const [envName, secretName, key] of [
      [
        "GSC_SERVICE_ACCOUNT_JSON",
        "temporal-google-web-insights",
        "GSC_SERVICE_ACCOUNT_JSON",
      ],
      [
        "GOOGLE_WEB_INSIGHTS_API_KEY",
        "temporal-google-web-insights",
        "GOOGLE_WEB_INSIGHTS_API_KEY",
      ],
      [
        "BING_WEBMASTER_API_KEY",
        "temporal-bing-webmaster",
        "BING_WEBMASTER_API_KEY",
      ],
      [
        "CLOUDFLARE_WEB_INSIGHTS_API_TOKEN",
        "temporal-cloudflare-web-insights",
        "credential",
      ],
      ...backblazeInventoryEnv,
      ["ASC_ISSUER_ID", "temporal-apple-asc", "issuer-id"],
      ["ASC_KEY_ID", "temporal-apple-asc", "key-id"],
      ["ASC_PRIVATE_KEY", "temporal-apple-asc", "credential"],
    ] as const) {
      const entry = infraEnv.find((variable) => variable.name === envName);
      expect(entry?.valueFrom?.secretKeyRef).toEqual({
        name: secretName,
        key,
      });
    }
    const policy = findTemporalResource(
      synthesized,
      "NetworkPolicy",
      "temporal-workers-seaweedfs-netpol",
    );
    expect(policy.spec).toEqual({
      podSelector: {
        matchExpressions: [
          {
            key: "component",
            operator: "In",
            // The finance worker is also admitted under its previous name.
            values: [...components, "monarch-worker"],
          },
        ],
      },
      policyTypes: ["Egress"],
      egress: [
        {
          to: [
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "seaweedfs" },
              },
              podSelector: {
                matchLabels: {
                  "app.kubernetes.io/name": "seaweedfs",
                  "app.kubernetes.io/instance": "seaweedfs",
                  "app.kubernetes.io/component": "s3",
                },
              },
            },
          ],
          ports: [{ port: 8333, protocol: "TCP" }],
        },
      ],
    });
  });

  test("permits the audit worker to reach only Grafana's named HTTP backend", () => {
    const policy = findTemporalResource(
      resources(),
      "NetworkPolicy",
      "temporal-infra-api-netpol",
    );
    const spec = z
      .object({
        podSelector: z.object({
          matchLabels: z.record(z.string(), z.string()),
        }),
        egress: z.array(
          z.object({
            to: z.array(z.unknown()).optional(),
            ports: z.array(
              z.object({
                port: z.union([z.string(), z.number()]),
                protocol: z.string(),
              }),
            ),
          }),
        ),
      })
      .parse(policy.spec);
    expect(spec.podSelector.matchLabels).toEqual({ component: "infra-worker" });
    expect(
      spec.egress.filter((rule) =>
        rule.ports.some((port) => port.port === "grafana"),
      ),
    ).toEqual([
      {
        to: [
          {
            namespaceSelector: {
              matchLabels: { "kubernetes.io/metadata.name": "prometheus" },
            },
            podSelector: {
              matchLabels: {
                "app.kubernetes.io/name": "grafana",
                "app.kubernetes.io/instance": "prometheus",
              },
            },
          },
        ],
        ports: [{ port: "grafana", protocol: "TCP" }],
      },
    ]);
  });
});

describe("Temporal reports worker internal endpoints", () => {
  test("wires Hub ingest and mail API endpoints, secrets, and egress policy on the reports worker", () => {
    const synthesized = resources();
    const { container } = findTemporalWorkerContainer(
      synthesized,
      "temporal-temporal-reports-worker",
    );
    expect(container.env).toContainEqual({
      name: "OPS_DASHBOARD_URL",
      value:
        "http://alert-dashboard-alert-dashboard-service.alert-dashboard:7341",
    });
    expect(container.env).toContainEqual({
      name: "MAIL_API_URL",
      value: "http://mail.mail.svc.cluster.local:7371",
    });
    const tokenEntry = container.env.find(
      (variable) => variable.name === "OPS_INGEST_TOKEN",
    );
    expect(tokenEntry?.valueFrom?.secretKeyRef).toMatchObject({
      key: "OPS_INGEST_TOKEN",
    });
    expect(tokenEntry?.valueFrom?.secretKeyRef.optional).toBeUndefined();
    const mailTokenEntry = container.env.find(
      (variable) => variable.name === "MAIL_API_TOKEN",
    );
    expect(mailTokenEntry?.valueFrom?.secretKeyRef).toMatchObject({
      key: "MAIL_API_TOKEN",
    });
    expect(mailTokenEntry?.valueFrom?.secretKeyRef.optional).toBeUndefined();

    const policy = findTemporalResource(
      synthesized,
      "NetworkPolicy",
      "temporal-reports-internal-netpol",
    );
    expect(policy.spec).toMatchObject({
      podSelector: { matchLabels: { component: "reports-worker" } },
      policyTypes: ["Egress"],
      egress: expect.arrayContaining([
        {
          to: [
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "mail" },
              },
              podSelector: { matchLabels: { app: "mail" } },
            },
          ],
          ports: [{ port: 7371, protocol: "TCP" }],
        },
        {
          to: [
            {
              namespaceSelector: {
                matchLabels: {
                  "kubernetes.io/metadata.name": "alert-dashboard",
                },
              },
            },
          ],
          ports: [{ port: 7341, protocol: "TCP" }],
        },
      ]),
    });
  });

  test("wires Test Engine ingest endpoint, secret, and egress policy on the scout worker", () => {
    const synthesized = resources();
    const { container } = findTemporalWorkerContainer(
      synthesized,
      "temporal-temporal-scout-worker",
    );
    expect(
      container.env.find(
        (variable) => variable.name === "TEST_ENGINE_INGEST_URL",
      )?.value,
    ).toBe("http://test-engine.test-engine.svc.cluster.local:7420");
    const tokenEntry = container.env.find(
      (variable) => variable.name === "TEST_ENGINE_INGEST_TOKEN",
    );
    expect(tokenEntry?.valueFrom?.secretKeyRef).toMatchObject({
      name: "temporal-test-engine-ingest",
      key: "TEST_ENGINE_INGEST_TOKEN",
    });
    expect(tokenEntry?.valueFrom?.secretKeyRef.optional).toBeUndefined();

    const policy = findTemporalResource(
      synthesized,
      "NetworkPolicy",
      "temporal-worker-test-engine-netpol",
    );
    expect(policy.spec).toMatchObject({
      podSelector: { matchLabels: { component: "scout-worker" } },
      policyTypes: ["Egress"],
      egress: [
        {
          to: [
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "test-engine" },
              },
              podSelector: { matchLabels: { app: "test-engine" } },
            },
          ],
          ports: [{ port: 7420, protocol: "TCP" }],
        },
      ],
    });
  });

  test("wires Merge producer token and Hub egress policy on the glitter context worker", () => {
    const synthesized = resources();
    const { container } = findTemporalWorkerContainer(
      synthesized,
      "temporal-temporal-glitter-context-worker",
    );
    const tokenEntry = container.env.find(
      (variable) => variable.name === "MERGE_GLITTER_CONTEXT_TOKEN",
    );
    expect(tokenEntry?.valueFrom?.secretKeyRef).toEqual({
      name: "merge-submit-glitter-context",
      key: "MERGE_GLITTER_CONTEXT_TOKEN",
    });

    const policy = synthesized.find(
      (resource) =>
        resource.kind === "NetworkPolicy" &&
        resource.metadata.name.includes("merge-glitter-context-worker-egress"),
    );
    expect(policy?.spec).toMatchObject({
      podSelector: { matchLabels: { component: "glitter-context-worker" } },
      policyTypes: ["Egress"],
      egress: [
        {
          to: [
            {
              namespaceSelector: {
                matchLabels: {
                  "kubernetes.io/metadata.name": "alert-dashboard",
                },
              },
              podSelector: { matchLabels: { app: "alert-dashboard" } },
            },
          ],
          ports: [{ port: 7341, protocol: "TCP" }],
        },
      ],
    });
  });
});
