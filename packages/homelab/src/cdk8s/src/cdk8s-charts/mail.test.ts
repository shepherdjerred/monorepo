import { beforeEach, describe, expect, it } from "vitest";
import { App, Chart } from "cdk8s";
import { parseAllDocuments } from "yaml";
import { z } from "zod";
import { applyApplicationReleasePolicy } from "@shepherdjerred/homelab/cdk8s/src/application-release-policy.ts";
import { createMailChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/mail.ts";
import { buildPostgresUrlExpr } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";
import { createPrometheusApp } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/prometheus.ts";
import { createCertManagerApp } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/cert-manager.ts";
import {
  HOMELAB_CA_BUNDLE,
  HOMELAB_CA_BUNDLE_FILE,
} from "@shepherdjerred/ops-model/kubernetes/homelab-ca.ts";
import { HOMELAB_CLUSTER_ISSUER_NAME } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/cluster-pki.ts";
import {
  ALERTMANAGER_MAIL_SMTP_CA_MOUNT_PATH,
  MAIL_SMTP_DNS_NAMES,
  MAIL_SMTP_TLS_MOUNT_PATH,
  MAIL_SMTP_TLS_SECRET,
  MAIL_SMTP_TLS_SERVER_NAME,
} from "@shepherdjerred/homelab/cdk8s/src/resources/mail/mail-smtp.ts";

const RenderedObjectSchema = z.looseObject({
  apiVersion: z.string(),
  kind: z.string(),
  metadata: z.looseObject({ name: z.string() }),
  spec: z.record(z.string(), z.unknown()).optional(),
});

function renderActiveMailByKind() {
  const parsed = z
    .array(RenderedObjectSchema)
    .parse(createMailChart(new App(), true).toJson());
  return {
    all: parsed,
    one: (kind: string, name?: string) =>
      parsed.find(
        (entry) =>
          entry.kind === kind &&
          (name === undefined || entry.metadata.name === name),
      ),
  };
}

const EnvVarSchema = z.looseObject({
  name: z.string(),
  value: z.string().optional(),
  valueFrom: z
    .looseObject({
      secretKeyRef: z.looseObject({ name: z.string() }).optional(),
    })
    .optional(),
});

const VolumeMountSchema = z.object({
  mountPath: z.string(),
  readOnly: z.boolean().optional(),
});

const MailDeploymentSpecSchema = z.object({
  strategy: z.object({ type: z.string() }),
  template: z.object({
    spec: z.object({
      terminationGracePeriodSeconds: z.number(),
      automountServiceAccountToken: z.boolean(),
      securityContext: z.object({ fsGroup: z.number() }),
      initContainers: z.array(
        z.looseObject({
          name: z.string(),
          command: z.array(z.string()).optional(),
          env: z.array(EnvVarSchema),
          volumeMounts: z.array(VolumeMountSchema),
        }),
      ),
      containers: z.array(
        z.looseObject({
          name: z.string(),
          env: z.array(EnvVarSchema),
          ports: z.array(
            z.object({ name: z.string(), containerPort: z.number() }),
          ),
          volumeMounts: z.array(VolumeMountSchema),
        }),
      ),
    }),
  }),
});

describe("createMailChart PostgreSQL and cutover wiring", () => {
  beforeEach(() => {
    resetProbeRegistry();
  });

  it("provisions 32Gi mail-postgresql, migrates and imports read-only mail-data before start, and removes MAIL_DATABASE_PATH", () => {
    const rendered = renderActiveMailByKind();

    expect(rendered.one("postgresql", "mail-postgresql")?.spec).toMatchObject({
      numberOfInstances: 1,
      postgresql: { version: "18" },
      volume: { size: "32Gi", storageClass: "zfs-ssd-lz4" },
      databases: { mail_db: "mail" },
    });
    expect(rendered.one("NetworkPolicy", "mail-pg-netpol")).toBeDefined();

    // Existing SQLite PVC is preserved until step-2 cleanup after live cutover + backup.
    expect(
      rendered.one("PersistentVolumeClaim", "mail-data")?.spec,
    ).toMatchObject({
      resources: { requests: { storage: "2Gi" } },
    });

    const podSpec = MailDeploymentSpecSchema.parse(
      rendered.one("Deployment")?.spec,
    );
    expect(podSpec.strategy.type).toBe("Recreate");
    expect(
      podSpec.template.spec.initContainers.map((container) => container.name),
    ).toEqual(["prisma-migrate", "sqlite-import"]);
    expect(podSpec.template.spec.initContainers[0]?.command).toEqual([
      "bunx",
      "--no-install",
      "prisma",
      "migrate",
      "deploy",
    ]);
    expect(podSpec.template.spec.initContainers[1]?.command).toEqual([
      "bun",
      "src/migration/import-sqlite.ts",
      "--from",
      "/var/lib/mail/mail.sqlite",
      "--cutover",
    ]);
    expect(podSpec.template.spec.initContainers[1]?.volumeMounts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          mountPath: "/var/lib/mail",
          readOnly: true,
        }),
      ]),
    );

    const credentials =
      "mail.mail-postgresql.credentials.postgresql.acid.zalan.do";
    for (const container of [
      ...podSpec.template.spec.initContainers,
      ...podSpec.template.spec.containers,
    ]) {
      const envNames = container.env.map((entry) => entry.name);
      expect(envNames.indexOf("DB_USER")).toBeGreaterThanOrEqual(0);
      expect(envNames.indexOf("DB_PASSWORD")).toBeLessThan(
        envNames.indexOf("DATABASE_URL"),
      );
      expect(
        container.env.find((entry) => entry.name === "DATABASE_URL")?.value,
      ).toBe(buildPostgresUrlExpr("mail-postgresql:5432", "mail_db"));
      for (const key of ["DB_USER", "DB_PASSWORD"]) {
        expect(
          container.env.find((entry) => entry.name === key)?.valueFrom
            ?.secretKeyRef,
        ).toMatchObject({ name: credentials });
      }
    }

    const mailContainer = podSpec.template.spec.containers[0];
    expect(
      mailContainer?.env.some((entry) => entry.name === "MAIL_DATABASE_PATH"),
    ).toBe(false);
    expect(
      mailContainer?.volumeMounts.some(
        (mount) => mount.mountPath === "/var/lib/mail",
      ),
    ).toBe(false);
  });
});

describe("createMailChart", () => {
  beforeEach(() => {
    resetProbeRegistry();
  });

  it("emits only the inactive ConfigMap marker when disabled", () => {
    const inactive = createMailChart(new App(), false).toJson();
    expect(inactive).toEqual([
      expect.objectContaining({
        kind: "ConfigMap",
        data: { active: "false" },
      }),
    ]);
  });

  it("renders 1Password credentials, STARTTLS leaf certificate, ports, caller ingress, and Fastmail :587 + Postgres :5432 egress", () => {
    const rendered = renderActiveMailByKind();

    expect(rendered.one("OnePasswordItem")?.spec).toEqual({
      itemPath: expect.stringContaining("/items/mail-secrets"),
    });

    expect(
      rendered.one("Certificate", MAIL_SMTP_TLS_SECRET)?.spec,
    ).toMatchObject({
      secretName: MAIL_SMTP_TLS_SECRET,
      commonName: "mail.mail.svc.cluster.local",
      dnsNames: MAIL_SMTP_DNS_NAMES,
      duration: "2160h",
      renewBefore: "720h",
      issuerRef: { name: "homelab-ca-issuer", kind: "ClusterIssuer" },
      privateKey: { rotationPolicy: "Always" },
    });

    const podSpec = MailDeploymentSpecSchema.parse(
      rendered.one("Deployment")?.spec,
    );

    expect(podSpec.strategy.type).toBe("Recreate");
    expect(podSpec.template.spec.automountServiceAccountToken).toBe(false);
    expect(podSpec.template.spec.securityContext.fsGroup).toBe(1000);
    // Longer than a stalled send: 15 s to connect, 15 s to greet, 30 s silent.
    expect(podSpec.template.spec.terminationGracePeriodSeconds).toBe(90);

    const mailContainer = podSpec.template.spec.containers[0];
    expect(mailContainer?.name).toBe("mail");
    expect(mailContainer?.ports).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "http", containerPort: 7370 }),
        expect.objectContaining({ name: "api", containerPort: 7371 }),
        expect.objectContaining({ name: "smtp", containerPort: 25 }),
      ]),
    );
    expect(mailContainer?.volumeMounts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          mountPath: MAIL_SMTP_TLS_MOUNT_PATH,
          readOnly: true,
        }),
      ]),
    );

    expect(rendered.one("Service", "mail")?.spec).toMatchObject({
      ports: expect.arrayContaining([
        expect.objectContaining({ name: "http", port: 7370 }),
        expect.objectContaining({ name: "api", port: 7371 }),
        expect.objectContaining({ name: "smtp", port: 25 }),
      ]),
    });

    expect(rendered.one("Ingress")?.spec).toMatchObject({
      defaultBackend: { service: { name: "mail", port: { number: 7370 } } },
      tls: [{ hosts: ["mail"] }],
    });

    expect(
      rendered.one("NetworkPolicy", "mail-app-netpol")?.spec,
    ).toMatchObject({
      ingress: expect.arrayContaining([
        {
          from: [
            {
              namespaceSelector: {
                matchLabels: {
                  "kubernetes.io/metadata.name": "alert-dashboard",
                },
              },
            },
            {
              namespaceSelector: {
                matchLabels: {
                  "kubernetes.io/metadata.name": "errors",
                },
              },
            },
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "media" },
              },
              podSelector: { matchLabels: { component: "media-network" } },
            },
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "temporal" },
              },
              podSelector: { matchLabels: { component: "reports-worker" } },
            },
          ],
          ports: [{ port: 7371, protocol: "TCP" }],
        },
        {
          from: [
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "storm-forum" },
              },
              podSelector: {
                matchLabels: { app: "storm-forum", component: "web" },
              },
            },
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "storm-forum" },
              },
              podSelector: {
                matchLabels: { app: "storm-forum", component: "release" },
              },
            },
            {
              namespaceSelector: {
                matchLabels: {
                  "kubernetes.io/metadata.name": "storm-forum-beta",
                },
              },
              podSelector: {
                matchLabels: { app: "storm-forum", component: "web" },
              },
            },
            {
              namespaceSelector: {
                matchLabels: {
                  "kubernetes.io/metadata.name": "storm-forum-beta",
                },
              },
              podSelector: {
                matchLabels: { app: "storm-forum", component: "release" },
              },
            },
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "prometheus" },
              },
              podSelector: {
                matchLabels: {
                  "app.kubernetes.io/name": "alertmanager",
                  "app.kubernetes.io/instance":
                    "prometheus-kube-prometheus-alertmanager",
                },
              },
            },
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "media" },
              },
            },
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "temporal" },
              },
              podSelector: { matchLabels: { component: "infra-worker" } },
            },
          ],
          ports: [{ port: 25, protocol: "TCP" }],
        },
      ]),
      egress: expect.arrayContaining([
        {
          to: [
            {
              podSelector: {
                matchLabels: {
                  "cluster-name": "mail-postgresql",
                },
              },
            },
          ],
          ports: [{ port: 5432, protocol: "TCP" }],
        },
        {
          to: [{ ipBlock: { cidr: "0.0.0.0/0" } }],
          ports: [{ port: 587, protocol: "TCP" }],
        },
      ]),
    });
  });
});

describe("Alertmanager mail SMTP TLS", () => {
  beforeEach(() => {
    resetProbeRegistry();
  });

  it("configures Alertmanager STARTTLS against mail.mail.svc.cluster.local:25 with the cluster CA", async () => {
    const app = new App({ outdir: ".test-synth-alertmanager-mail-smtp-tls" });
    const chart = new Chart(app, "apps", {
      namespace: "argocd",
      disableResourceNameHashes: true,
    });
    createCertManagerApp(chart);
    await createPrometheusApp(chart);
    applyApplicationReleasePolicy(app);

    const resources = parseAllDocuments(app.synthYaml()).flatMap((doc) => {
      const parsed = RenderedObjectSchema.safeParse(doc.toJSON());
      return parsed.success ? [parsed.data] : [];
    });
    const find = (kind: string, name: string) =>
      resources.find((r) => r.kind === kind && r.metadata.name === name);

    expect(find("Certificate", "homelab-issuing-ca")?.spec).toMatchObject({
      isCA: true,
      privateKey: { rotationPolicy: "Always" },
    });
    expect(
      find("ClusterIssuer", HOMELAB_CLUSTER_ISSUER_NAME)?.metadata,
    ).not.toHaveProperty("namespace");

    // Alertmanager trusts the cluster bundle, not a placeholder leaf's ca.crt.
    expect(find("Certificate", "alertmanager-mail-smtp-ca")).toBeUndefined();

    const prometheusApp = find("Application", "prometheus");
    const alertmanager = z
      .object({
        source: z.object({
          helm: z.object({
            valuesObject: z.object({
              alertmanager: z.object({
                config: z.object({
                  global: z.object({
                    smtp_require_tls: z.literal(true),
                    smtp_smarthost: z.literal(
                      `${MAIL_SMTP_TLS_SERVER_NAME}:25`,
                    ),
                    smtp_tls_config: z.object({
                      ca_file: z.literal(
                        `${ALERTMANAGER_MAIL_SMTP_CA_MOUNT_PATH}/${HOMELAB_CA_BUNDLE_FILE}`,
                      ),
                      server_name: z.literal(MAIL_SMTP_TLS_SERVER_NAME),
                      insecure_skip_verify: z.literal(false),
                    }),
                  }),
                }),
                alertmanagerSpec: z.object({
                  secrets: z.array(z.string()),
                  configMaps: z.array(z.string()),
                }),
              }),
            }),
          }),
        }),
      })
      .parse(prometheusApp?.spec).source.helm.valuesObject.alertmanager;

    expect(alertmanager.alertmanagerSpec.secrets).toContain(
      "alertmanager-mail-smtp",
    );
    expect(alertmanager.alertmanagerSpec.configMaps).toEqual([
      HOMELAB_CA_BUNDLE,
    ]);
    expect(ALERTMANAGER_MAIL_SMTP_CA_MOUNT_PATH).toBe(
      "/etc/alertmanager/configmaps/homelab-ca-bundle",
    );
  }, 60_000);
});
