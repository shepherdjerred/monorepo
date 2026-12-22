import { describe, expect, test } from "vitest";
import { App, Chart } from "cdk8s";
import { z } from "zod";
import { createAlertDashboardChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/platform/alert-dashboard.ts";
import { createAlertDashboardDeployment } from "./index.ts";
import type { MergeRelease } from "@shepherdjerred/ops-model/merge-release.ts";
import { fixtureMergeRelease } from "@shepherdjerred/ops-model/merge-release.testing.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";
import {
  buildPostgresUrlExpr,
  singleAppDatabase,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import {
  DELIVERY_ENDPOINT,
  ERRORS_ADMIN_ENDPOINT,
  EXPERIMENTS_INTERNAL_ENDPOINT,
  TRACKER_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import { PostgresqlSpecUsers } from "@shepherdjerred/homelab/cdk8s/generated/imports/acid.zalan.do";

const SecurityContextSchema = z
  .object({
    allowPrivilegeEscalation: z.literal(false),
    capabilities: z.object({ drop: z.array(z.string()) }),
    privileged: z.literal(false),
    readOnlyRootFilesystem: z.literal(true),
    runAsGroup: z.literal(1000),
    runAsNonRoot: z.literal(true),
    runAsUser: z.literal(1000),
    seccompProfile: z.object({ type: z.literal("RuntimeDefault") }),
  })
  .loose();

const ContainerSchema = z
  .object({
    name: z.string(),
    args: z.array(z.string()).optional(),
    volumeMounts: z.array(
      z.object({ name: z.string(), mountPath: z.string() }).loose(),
    ),
    env: z
      .array(
        z
          .object({
            name: z.string(),
            value: z.string().optional(),
            valueFrom: z
              .object({
                secretKeyRef: z
                  .object({
                    key: z.string(),
                    optional: z.boolean().optional(),
                  })
                  .loose(),
              })
              .optional(),
          })
          .loose(),
      )
      .optional(),
    securityContext: SecurityContextSchema,
  })
  .loose();

const DeploymentSchema = z.object({
  kind: z.literal("Deployment"),
  metadata: z.object({ name: z.literal("alert-dashboard") }).loose(),
  spec: z.object({
    strategy: z.unknown().optional(),
    template: z.object({
      spec: z
        .object({
          volumes: z.array(
            z
              .object({
                name: z.string(),
                persistentVolumeClaim: z
                  .object({ claimName: z.string() })
                  .loose()
                  .optional(),
              })
              .loose(),
          ),
          initContainers: z.array(ContainerSchema),
          containers: z.array(ContainerSchema),
        })
        .loose(),
    }),
  }),
});

const PersistentVolumeClaimSchema = z.object({
  kind: z.literal("PersistentVolumeClaim"),
  metadata: z.object({ name: z.literal("alert-dashboard-data") }).loose(),
  spec: z.object({
    resources: z.object({ requests: z.object({ storage: z.string() }) }),
  }),
});

const DATA_PATH = "/data";
const HUB_DATABASE_URL = buildPostgresUrlExpr(
  "alert-dashboard-postgresql:5432",
  "alert_dashboard_db",
);
const MAIL_API_URL = "http://mail.mail.svc.cluster.local:7371";

function synthesizeDeployment(): z.infer<typeof DeploymentSchema> {
  const app = new App();
  createAlertDashboardChart(app);
  const manifests = z.array(z.unknown()).parse(app.charts.at(0)?.toJson());
  const deployment = manifests
    .map((manifest) => DeploymentSchema.safeParse(manifest))
    .find((result) => result.success)?.data;
  if (deployment === undefined) {
    throw new Error("Missing Deployment/alert-dashboard manifest");
  }
  return deployment;
}

const preparedRelease: MergeRelease = { stage: "prepared" };
function synthesizeManifestsWithAgents(
  agentsEnabled: boolean,
  merge: MergeRelease = preparedRelease,
) {
  resetProbeRegistry();
  const chart = new Chart(new App(), "alert-dashboard", {
    namespace: "alert-dashboard",
    disableResourceNameHashes: true,
  });
  const hubDatabase = singleAppDatabase(chart, {
    app: "alert-dashboard",
    provision: true,
    userFlags: [PostgresqlSpecUsers.CREATEDB],
  });
  const incidentsDatabase = singleAppDatabase(chart, {
    app: "incidents",
    provision: true,
    userFlags: [PostgresqlSpecUsers.CREATEDB],
    envPrefix: "INCIDENTS_",
  });
  const securityDatabase = singleAppDatabase(chart, {
    app: "security",
    provision: true,
    userFlags: [PostgresqlSpecUsers.CREATEDB],
    envPrefix: "SECURITY_",
  });
  createAlertDashboardDeployment(
    chart,
    {
      hub: hubDatabase,
      incidents: incidentsDatabase,
      security: securityDatabase,
    },
    {
      agentsEnabled,
      merge,
    },
  );
  const manifests = chart.toJson();
  const pod = DeploymentSchema.parse(
    manifests.find((resource) => resource.kind === "Deployment"),
  ).spec.template.spec;
  return { manifests, pod };
}

test("Merge provisions only its module database and auth field, with migration before Hub startup", () => {
  const prepared = synthesizeManifestsWithAgents(true);
  expect(JSON.stringify(prepared.manifests)).not.toContain("MERGE_");
  const { manifests, pod } = synthesizeManifestsWithAgents(
    true,
    fixtureMergeRelease("provisioned"),
  );
  const text = JSON.stringify(manifests);
  expect(text).not.toContain("MERGE_GITHUB");
  expect(text).not.toContain("MERGE_WOODPECKER");
  expect(text).toContain("merge-pg-netpol");
  expect(text).toContain("merge-postgresql");
  const init = pod.initContainers.find(
    (container) => container.name === "merge-migrate",
  );
  expect(init).toMatchObject({
    command: [
      "bun",
      "run",
      "--cwd",
      "/app/packages/alert-dashboard",
      "migrate:merge",
    ],
  });
  expect(init?.env?.map((entry) => entry.name)).toEqual([
    "TZ",
    "MERGE_DB_USER",
    "MERGE_DB_PASSWORD",
    "MERGE_DATABASE_URL",
    "HOME",
  ]);
  const server = pod.containers[0];
  expect(server?.env).toContainEqual({
    name: "MERGE_DATABASE_URL",
    value: buildPostgresUrlExpr("merge-postgresql:5432", "merge_db", "MERGE_"),
  });
  expect(server?.env).toContainEqual({
    name: "MERGE_WORKER_TOKEN",
    valueFrom: {
      secretKeyRef: { name: "merge-auth", key: "MERGE_WORKER_TOKEN" },
    },
  });
});

test("Agents uses a projected token and read-only ingress observation after activation", () => {
  const { manifests, pod } = synthesizeManifestsWithAgents(true);
  expect(pod).toMatchObject({
    automountServiceAccountToken: false,
    serviceAccountName: "hub-experiments-ingress-observer",
  });
  const { volumes } = z
    .object({ volumes: z.array(z.object({ name: z.string() }).loose()) })
    .loose()
    .parse(pod);
  expect(
    volumes.filter((volume) => volume.name === "ingress-observer"),
  ).toHaveLength(1);
  expect(pod.containers[0]).toMatchObject({
    volumeMounts: expect.arrayContaining([
      {
        name: "ingress-observer",
        mountPath: "/var/run/hub-experiments-ingress",
        readOnly: true,
      },
    ]),
    env: expect.arrayContaining([
      {
        name: "AGENTS_INTERNAL_URL",
        value: "http://agents.agents.svc.cluster.local:7460",
      },
      {
        name: "AGENTS_API_URL",
        value: "http://agents.agents.svc.cluster.local:7460",
      },
      {
        name: "AGENTS_INGRESS_IDENTITY_DIR",
        value: "/var/run/hub-experiments-ingress",
      },
      {
        name: "AGENTS_HUB_TOKEN",
        valueFrom: {
          secretKeyRef: expect.objectContaining({ key: "AGENTS_HUB_TOKEN" }),
        },
      },
      {
        name: "AGENTS_SERVICE_TOKEN",
        valueFrom: {
          secretKeyRef: expect.objectContaining({
            key: "AGENTS_SERVICE_TOKEN",
          }),
        },
      },
    ]),
  });
  expect(manifests.filter((resource) => resource.kind === "Role")).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        metadata: {
          name: "hub-experiments-ingress-observer",
          namespace: "alert-dashboard",
        },
        rules: [
          {
            apiGroups: ["networking.k8s.io"],
            resources: ["ingresses"],
            resourceNames: [
              "alert-dashboard-alert-dashboard-hub-ingress-ingress",
            ],
            verbs: ["get"],
          },
        ],
      }),
      expect.objectContaining({
        metadata: {
          name: "hub-experiments-ingress-observer",
          namespace: "tailscale",
        },
        rules: [
          { apiGroups: [""], resources: ["pods"], verbs: ["list"] },
          { apiGroups: ["apps"], resources: ["statefulsets"], verbs: ["get"] },
        ],
      }),
    ]),
  );
  resetProbeRegistry();
});

test("the Hub deployment omits Agents credentials when agentsEnabled is false", () => {
  const { pod } = synthesizeManifestsWithAgents(false);
  expect(
    pod.containers[0]?.env?.some(
      ({ name }) => name.startsWith("AGENTS_") || name.startsWith("BRIM_"),
    ),
  ).toBe(false);
  resetProbeRegistry();
});

test("the activated Hub deployment carries Agents proxy and service credentials", () => {
  const pod = synthesizeDeployment().spec.template.spec;
  expect(pod.containers[0]?.env).toEqual(
    expect.arrayContaining([
      {
        name: "AGENTS_INTERNAL_URL",
        value: "http://agents.agents.svc.cluster.local:7460",
      },
      {
        name: "AGENTS_API_URL",
        value: "http://agents.agents.svc.cluster.local:7460",
      },
      expect.objectContaining({ name: "AGENTS_HUB_TOKEN" }),
      expect.objectContaining({ name: "AGENTS_SERVICE_TOKEN" }),
    ]),
  );
});

const IngressSchema = z.object({
  kind: z.literal("Ingress"),
  spec: z
    .object({
      ingressClassName: z.string(),
      tls: z.array(z.object({ hosts: z.array(z.string()) })),
    })
    .loose(),
});

function synthesizeTailnetHosts(): string[] {
  const app = new App();
  createAlertDashboardChart(app);
  const manifests = z.array(z.unknown()).parse(app.charts.at(0)?.toJson());
  return manifests
    .map((manifest) => IngressSchema.safeParse(manifest))
    .filter((result) => result.success)
    .filter((result) => result.data.spec.ingressClassName === "tailscale")
    .flatMap((result) => result.data.spec.tls.flatMap((tls) => tls.hosts));
}

function synthesizePersistentVolumeClaim(): z.infer<
  typeof PersistentVolumeClaimSchema
> {
  const app = new App();
  createAlertDashboardChart(app);
  const manifests = z.array(z.unknown()).parse(app.charts.at(0)?.toJson());
  const claim = manifests
    .map((manifest) => PersistentVolumeClaimSchema.safeParse(manifest))
    .find((result) => result.success)?.data;
  if (claim === undefined) {
    throw new Error("Missing alert-dashboard data claim");
  }
  return claim;
}

function expectHubDatabaseEnv(
  container: z.infer<typeof ContainerSchema> | undefined,
): void {
  const hubCredentials =
    "alert-dashboard.alert-dashboard-postgresql.credentials.postgresql.acid.zalan.do";
  const env = container?.env ?? [];
  const names = env.map((entry) => entry.name);
  expect(names.indexOf("DB_USER")).toBeGreaterThanOrEqual(0);
  expect(names.indexOf("DB_USER")).toBeLessThan(names.indexOf("DATABASE_URL"));
  expect(names.indexOf("DB_PASSWORD")).toBeLessThan(
    names.indexOf("DATABASE_URL"),
  );
  expect(env.find((entry) => entry.name === "DATABASE_URL")?.value).toBe(
    HUB_DATABASE_URL,
  );
  for (const key of ["DB_USER", "DB_PASSWORD"]) {
    const ref = env.find((entry) => entry.name === key)?.valueFrom
      ?.secretKeyRef;
    expect(ref).toMatchObject({ name: hubCredentials });
    expect(ref?.optional).not.toBe(true);
  }
}

test("retains the legacy SQLite PVC read-only on sqlite-import and connects Hub to its own PostgreSQL cluster", () => {
  const podSpec = synthesizeDeployment().spec.template.spec;
  const dataVolume = podSpec.volumes.find(
    (volume) =>
      volume.persistentVolumeClaim?.claimName === "alert-dashboard-data",
  );
  expect(dataVolume?.persistentVolumeClaim?.claimName).toBe(
    "alert-dashboard-data",
  );
  expect(podSpec.initContainers.map((container) => container.name)).toEqual([
    "prisma-migrate",
    "sqlite-import",
    "incidents-prisma-migrate",
    "security-prisma-migrate",
    "merge-migrate",
  ]);

  const prismaMigrate = podSpec.initContainers.find(
    (container) => container.name === "prisma-migrate",
  );
  const sqliteImport = podSpec.initContainers.find(
    (container) => container.name === "sqlite-import",
  );
  const server = podSpec.containers.find(
    (container) => container.name === "alert-dashboard",
  );

  // Only sqlite-import mounts the legacy SQLite PVC, and strictly read-only.
  expect(sqliteImport?.volumeMounts).toContainEqual({
    name: dataVolume?.name,
    mountPath: DATA_PATH,
    readOnly: true,
  });
  expect(
    prismaMigrate?.volumeMounts.some((mount) => mount.mountPath === DATA_PATH),
  ).toBe(false);
  expect(
    server?.volumeMounts.some((mount) => mount.mountPath === DATA_PATH),
  ).toBe(false);

  expectHubDatabaseEnv(prismaMigrate);
  expectHubDatabaseEnv(sqliteImport);
  expectHubDatabaseEnv(server);

  expect(prismaMigrate?.args).toEqual([
    "cd /app/packages/alert-dashboard && bunx --no-install prisma migrate deploy",
  ]);
  expect(sqliteImport?.args).toEqual([
    "cd /app/packages/alert-dashboard && bun src/infrastructure/migration/sqlite-import.ts",
  ]);
  expect(
    sqliteImport?.env?.find((entry) => entry.name === "LEGACY_SQLITE_PATH")
      ?.value,
  ).toBe("/data/alert-dashboard.db");
});

describe("Alert Dashboard deployment", () => {
  test("reserves enough ZFS quota for the ledger and retained snapshots", () => {
    expect(
      synthesizePersistentVolumeClaim().spec.resources.requests.storage,
    ).toBe("64Gi");
  });

  test("keeps the main-branch container hardening on every container", () => {
    const podSpec = synthesizeDeployment().spec.template.spec;
    const allContainers = [...podSpec.initContainers, ...podSpec.containers];
    expect(allContainers).toHaveLength(6);

    for (const container of allContainers) {
      expect(container.securityContext).toMatchObject({
        allowPrivilegeEscalation: false,
        capabilities: { drop: ["ALL"] },
        privileged: false,
        readOnlyRootFilesystem: true,
        runAsGroup: 1000,
        runAsNonRoot: true,
        runAsUser: 1000,
        seccompProfile: { type: "RuntimeDefault" },
      });
    }
  });

  test("migrates and connects Incidents to its own PostgreSQL without colliding with Hub's PostgreSQL env", () => {
    const podSpec = synthesizeDeployment().spec.template.spec;
    const migrate = podSpec.initContainers.find(
      (container) => container.name === "incidents-prisma-migrate",
    );
    const server = podSpec.containers.find(
      (container) => container.name === "alert-dashboard",
    );
    expect(podSpec.initContainers.map((container) => container.name)).toEqual([
      "prisma-migrate",
      "sqlite-import",
      "incidents-prisma-migrate",
      "security-prisma-migrate",
      "merge-migrate",
    ]);
    expect(migrate?.args).toEqual([
      "cd /app/packages/incidents && bunx --no-install prisma migrate deploy",
    ]);
    const credentials =
      "incidents.incidents-postgresql.credentials.postgresql.acid.zalan.do";
    for (const container of [migrate, server]) {
      const env = container?.env ?? [];
      const names = env.map((entry) => entry.name);
      // kubelet expands `$(INCIDENTS_DB_USER)` only from variables declared earlier.
      expect(names.indexOf("INCIDENTS_DB_USER")).toBeLessThan(
        names.indexOf("INCIDENTS_DATABASE_URL"),
      );
      expect(names.indexOf("INCIDENTS_DB_PASSWORD")).toBeLessThan(
        names.indexOf("INCIDENTS_DATABASE_URL"),
      );
      expect(names.indexOf("INCIDENTS_DB_USER")).toBeGreaterThanOrEqual(0);
      expect(
        env.find((entry) => entry.name === "INCIDENTS_DATABASE_URL")?.value,
      ).toBe(
        buildPostgresUrlExpr(
          "incidents-postgresql:5432",
          "incidents_db",
          "INCIDENTS_",
        ),
      );
      for (const key of ["INCIDENTS_DB_USER", "INCIDENTS_DB_PASSWORD"]) {
        const ref = env.find((entry) => entry.name === key)?.valueFrom
          ?.secretKeyRef;
        expect(ref).toMatchObject({ name: credentials });
        expect(ref?.optional).not.toBe(true);
      }
    }
    expect(
      server?.env?.find((entry) => entry.name === "DATABASE_URL")?.value,
    ).toBe(HUB_DATABASE_URL);
    expect(migrate?.env?.some((entry) => entry.name === "DATABASE_URL")).toBe(
      false,
    );
    expect(migrate?.env?.some((entry) => entry.name === "DB_USER")).toBe(false);
  });

  test("uses the outbound mail broker HTTP API for email delivery", () => {
    const podSpec = synthesizeDeployment().spec.template.spec;
    const dashboardContainer = podSpec.containers.find(
      (container) => container.name === "alert-dashboard",
    );

    expect(
      dashboardContainer?.env?.find((entry) => entry.name === "MAIL_API_URL")
        ?.value,
    ).toBe(MAIL_API_URL);
    expect(
      dashboardContainer?.env?.find((entry) => entry.name === "MAIL_API_TOKEN")
        ?.valueFrom?.secretKeyRef,
    ).toMatchObject({ key: "MAIL_API_TOKEN" });
    expect(
      dashboardContainer?.env?.some((entry) =>
        entry.name.startsWith("POSTAL_"),
      ),
    ).toBe(false);
  });

  test("serves Hub on the hub tailnet host only", () => {
    expect(synthesizeTailnetHosts()).toEqual(["hub"]);
  });

  test("requires the ops ingest and Home Assistant tokens and wires Prometheus, Home Assistant and Flags", () => {
    const env =
      synthesizeDeployment().spec.template.spec.containers.find(
        (container) => container.name === "alert-dashboard",
      )?.env ?? [];
    const entry = (name: string) => env.find((item) => item.name === name);

    expect(entry("OPS_INGEST_TOKEN")?.valueFrom?.secretKeyRef).toMatchObject({
      key: "OPS_INGEST_TOKEN",
    });
    expect(
      entry("OPS_INGEST_TOKEN")?.valueFrom?.secretKeyRef.optional,
    ).not.toBe(true);
    expect(entry("HOMEASSISTANT_URL")?.value).toBe(
      "http://home-homeassistant-service.home.svc.cluster.local:8123",
    );
    expect(entry("HOMEASSISTANT_TOKEN")?.valueFrom?.secretKeyRef).toMatchObject(
      {
        key: "HOMEASSISTANT_TOKEN",
        name: "alert-dashboard-alert-dashboard-ha-1p",
      },
    );
    expect(
      entry("HOMEASSISTANT_TOKEN")?.valueFrom?.secretKeyRef.optional,
    ).not.toBe(true);
    expect(entry("PROMETHEUS_URL")?.value).toBe(
      "http://prometheus-kube-prometheus-prometheus.prometheus:9090",
    );
    expect(entry("FEATURE_FLAGS_MODE")?.value).toBe("flags");
    expect(entry("FLAGS_DEPLOYMENT")?.value).toBe("alert-dashboard/prod");
    expect(entry("FLAGS_URL")?.value).toBe(
      "http://flags.flags.svc.cluster.local:7361",
    );
  });

  test("wires Tempo and SeaweedFS llm-archive access with required S3 credentials", () => {
    const env =
      synthesizeDeployment().spec.template.spec.containers.find(
        (container) => container.name === "alert-dashboard",
      )?.env ?? [];
    const entry = (name: string) => env.find((item) => item.name === name);

    expect(entry("TEMPO_URL")?.value).toBe(
      "http://tempo.tempo.svc.cluster.local:3200",
    );
    expect(entry("LLM_ARCHIVE_S3_BUCKET")?.value).toBe("llm-archive");
    expect(entry("LLM_ARCHIVE_S3_PREFIX")?.value).toBe("llm");
    expect(entry("S3_ENDPOINT")?.value).toBe(
      "http://seaweedfs-s3.seaweedfs.svc.cluster.local:8333",
    );
    const keyIdRef = entry("AWS_ACCESS_KEY_ID")?.valueFrom?.secretKeyRef;
    const secretRef = entry("AWS_SECRET_ACCESS_KEY")?.valueFrom?.secretKeyRef;
    expect(keyIdRef).toMatchObject({
      key: "SEAWEEDFS_ACCESS_KEY_ID",
      name: "alert-dashboard-alert-dashboard-s3-1p",
    });
    expect(keyIdRef?.optional).not.toBe(true);
    expect(secretRef).toMatchObject({
      key: "SEAWEEDFS_SECRET_ACCESS_KEY",
      name: "alert-dashboard-alert-dashboard-s3-1p",
    });
    expect(secretRef?.optional).not.toBe(true);
  });
});

test("registers the private Experiments connection with a required broker credential", () => {
  const server = synthesizeDeployment().spec.template.spec.containers.find(
    (container) => container.name === "alert-dashboard",
  );
  const settings = new Map(server?.env?.map((entry) => [entry.name, entry]));
  expect(settings.get("EXPERIMENTS_INTERNAL_URL")?.value).toBe(
    EXPERIMENTS_INTERNAL_ENDPOINT.url,
  );
  const credential = settings.get("EXPERIMENTS_HUB_TOKEN")?.valueFrom
    ?.secretKeyRef;
  expect(credential).toMatchObject({
    key: "EXPERIMENTS_HUB_TOKEN",
    name: "alert-dashboard-hub-experiments-auth",
  });
  expect(credential?.optional).not.toBe(true);
  const identityDir = settings.get(
    "HUB_EXPERIMENTS_INGRESS_IDENTITY_DIR",
  )?.value;
  expect(identityDir).toBe("/var/run/hub-experiments-ingress");
  expect(server?.volumeMounts).toContainEqual(
    expect.objectContaining({ mountPath: identityDir }),
  );
});

function expectSecurityDatabaseEnv(
  container: z.infer<typeof ContainerSchema>,
): void {
  const credentials =
    "security.security-postgresql.credentials.postgresql.acid.zalan.do";
  const env = container.env ?? [];
  const names = env.map((entry) => entry.name);
  const byName = new Map(env.map((entry) => [entry.name, entry]));
  // kubelet expands `$(SECURITY_DB_USER)` only from variables declared earlier.
  expect(names.indexOf("SECURITY_DB_USER")).toBeGreaterThanOrEqual(0);
  expect(names.indexOf("SECURITY_DB_USER")).toBeLessThan(
    names.indexOf("SECURITY_DATABASE_URL"),
  );
  expect(names.indexOf("SECURITY_DB_PASSWORD")).toBeLessThan(
    names.indexOf("SECURITY_DATABASE_URL"),
  );
  expect(byName.get("SECURITY_DATABASE_URL")?.value).toBe(
    buildPostgresUrlExpr(
      "security-postgresql:5432",
      "security_db",
      "SECURITY_",
    ),
  );
  for (const key of ["SECURITY_DB_USER", "SECURITY_DB_PASSWORD"]) {
    const ref = byName.get(key)?.valueFrom?.secretKeyRef;
    expect(ref).toMatchObject({ name: credentials });
    expect(ref?.optional).not.toBe(true);
  }
}

test("migrates and connects Security to its own PostgreSQL without colliding with Hub or Incidents PostgreSQL env", () => {
  const podSpec = synthesizeDeployment().spec.template.spec;
  const migrate = podSpec.initContainers.find(
    (container) => container.name === "security-prisma-migrate",
  );
  const server = podSpec.containers.find(
    (container) => container.name === "alert-dashboard",
  );
  if (migrate === undefined || server === undefined) {
    throw new Error(
      "Missing security-prisma-migrate or alert-dashboard container",
    );
  }
  expect(migrate.args).toEqual([
    "cd /app/packages/security && bunx --no-install prisma migrate deploy",
  ]);
  expectSecurityDatabaseEnv(migrate);
  expectSecurityDatabaseEnv(server);

  const serverEnv = new Map(
    (server.env ?? []).map((entry) => [entry.name, entry]),
  );
  expect(serverEnv.get("DATABASE_URL")?.value).toBe(HUB_DATABASE_URL);
  expect(serverEnv.get("DB_USER")?.valueFrom?.secretKeyRef).toMatchObject({
    name: "alert-dashboard.alert-dashboard-postgresql.credentials.postgresql.acid.zalan.do",
  });
  expect(serverEnv.get("INCIDENTS_DATABASE_URL")?.value).toBe(
    buildPostgresUrlExpr(
      "incidents-postgresql:5432",
      "incidents_db",
      "INCIDENTS_",
    ),
  );
  expect(
    serverEnv.get("INCIDENTS_DB_USER")?.valueFrom?.secretKeyRef,
  ).toMatchObject({
    name: "incidents.incidents-postgresql.credentials.postgresql.acid.zalan.do",
  });

  const migrateEnvNames = new Set(
    (migrate.env ?? []).map((entry) => entry.name),
  );
  for (const forbidden of [
    "DATABASE_URL",
    "INCIDENTS_DATABASE_URL",
    "INCIDENTS_DB_USER",
    "INCIDENTS_DB_PASSWORD",
    "DB_USER",
    "DB_PASSWORD",
  ]) {
    expect(migrateEnvNames.has(forbidden)).toBe(false);
  }
});

test("wires internal BFF URLs and egress rules for Tracker, Errors, and Delivery", () => {
  const server = synthesizeDeployment().spec.template.spec.containers.find(
    (container) => container.name === "alert-dashboard",
  );
  const env = new Map(
    (server?.env ?? []).map((entry) => [entry.name, entry.value]),
  );
  expect(env.get("TRACKER_INTERNAL_URL")).toBe(TRACKER_ENDPOINT.url);
  expect(env.get("ERRORS_INTERNAL_URL")).toBe(ERRORS_ADMIN_ENDPOINT.url);
  expect(env.get("DELIVERY_INTERNAL_URL")).toBe(DELIVERY_ENDPOINT.url);
  expect(
    server?.env?.find((entry) => entry.name === "DELIVERY_READ_TOKEN")
      ?.valueFrom?.secretKeyRef,
  ).toMatchObject({ key: "DELIVERY_READ_TOKEN" });

  resetProbeRegistry();
  const app = new App();
  createAlertDashboardChart(app);
  const manifests = z.array(z.unknown()).parse(app.charts.at(0)?.toJson());
  const netpol = z
    .object({
      spec: z.object({
        egress: z.array(
          z.object({
            to: z.array(z.unknown()).optional(),
            ports: z.array(z.unknown()).optional(),
          }),
        ),
      }),
    })
    .parse(
      manifests.find((manifest) => {
        const parsed = z
          .object({
            kind: z.string(),
            metadata: z.object({ name: z.string() }),
          })
          .safeParse(manifest);
        return (
          parsed.success &&
          parsed.data.kind === "NetworkPolicy" &&
          parsed.data.metadata.name === "alert-dashboard-app-netpol"
        );
      }),
    );

  for (const endpoint of [
    TRACKER_ENDPOINT,
    ERRORS_ADMIN_ENDPOINT,
    DELIVERY_ENDPOINT,
  ]) {
    expect(netpol.spec.egress).toContainEqual({
      to: [endpoint.peer()],
      ports: [{ port: endpoint.port, protocol: "TCP" }],
    });
  }
});

test("gives alert-dashboard CPU headroom, RollingUpdate strategy, and 5s liveness/readiness probe timeouts", () => {
  const deployment = synthesizeDeployment();
  expect(deployment.spec.strategy).toEqual({
    type: "RollingUpdate",
    rollingUpdate: { maxSurge: 1, maxUnavailable: 0 },
  });
  const server = deployment.spec.template.spec.containers.find(
    (container) => container.name === "alert-dashboard",
  );
  const parsed = z
    .object({
      resources: z.object({
        requests: z.object({ cpu: z.string(), memory: z.string() }),
        limits: z.object({ cpu: z.string(), memory: z.string() }),
      }),
      livenessProbe: z.object({ timeoutSeconds: z.number() }),
      readinessProbe: z.object({ timeoutSeconds: z.number() }),
    })
    .loose()
    .parse(server);
  expect(parsed.resources).toEqual({
    requests: { cpu: "250m", memory: "512Mi" },
    limits: { cpu: "2000m", memory: "1024Mi" },
  });
  expect(parsed.livenessProbe.timeoutSeconds).toBe(5);
  expect(parsed.readinessProbe.timeoutSeconds).toBe(5);
});
