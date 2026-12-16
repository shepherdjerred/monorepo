import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { tailnetService } from "homelab/src/platform-model.ts";
import type { Chart } from "cdk8s";
import {
  Cpu,
  DeploymentStrategy,
  EnvValue,
  Secret,
  Volume,
} from "cdk8s-plus-31";
import { Size } from "cdk8s";
import { IntOrString } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { ZfsNvmeVolume } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/zfs-nvme-volume.ts";
import {
  AGENTS_ENDPOINT,
  DELIVERY_ENDPOINT,
  ERRORS_ADMIN_ENDPOINT,
  ERRORS_INGEST_ENDPOINT,
  EXPERIMENTS_INTERNAL_ENDPOINT,
  MAIL_API_ENDPOINT,
  TRACKER_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import type { SingleAppDatabase } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import {
  flagsEnv,
  otelEnv,
  seaweedfsS3,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import {
  FirstPartyWebService,
  type FirstPartyInitContainer,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/web-service.ts";
import {
  ALERTMANAGER_GATEWAY_PORT,
  PROMETHEUS_GATEWAY_PORT,
} from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/monitoring-auth-gateways.ts";
import { PROMETHEUS_VAULT_ITEM_ID } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/prometheus-resources.ts";
import {
  alertmanagerPeer,
  blackboxProbeIngressRule,
  grafanaPeer,
  nsPeer,
  prometheusServerPeer,
  tcp,
  tailscaleIngressRule,
  flagsEgress,
  homeAssistantEgressRule,
  otlpEgress,
  prometheusIngressRule,
  seaweedfsEgress,
  dnsEgressRule,
  kubernetesApiEgressRule,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { createTailscaleIngressObserver } from "@shepherdjerred/homelab/cdk8s/src/misc/tailscale-ingress-observer.ts";
import {
  experimentsHubConfig,
  EXPERIMENTS_OPERATOR_LOGIN,
} from "@shepherdjerred/homelab/cdk8s/src/resources/experiments/index.ts";
import { AGENTS_ACTIVE } from "@shepherdjerred/homelab/cdk8s/src/resources/agents/index.ts";

const IMAGE = firstPartyImageRecipe("alert-dashboard");
const HUB_INGRESS_IDENTITY_DIR = "/var/run/hub-experiments-ingress";

function experimentsEnv(chart: Chart): Record<string, EnvValue> {
  if (!experimentsHubConfig.active) return {};
  const item = onePasswordSecret(
    chart,
    "hub-experiments-auth",
    experimentsHubConfig.authItem,
  );
  const secret = Secret.fromSecretName(
    chart,
    "hub-experiments-auth-secret",
    item.name,
  );
  return {
    EXPERIMENTS_INTERNAL_URL: EnvValue.fromValue(
      EXPERIMENTS_INTERNAL_ENDPOINT.url,
    ),
    EXPERIMENTS_HUB_TOKEN: EnvValue.fromSecretValue({
      secret,
      key: "EXPERIMENTS_HUB_TOKEN",
    }),
    HUB_EXPERIMENTS_INGRESS_IDENTITY_DIR: EnvValue.fromValue(
      HUB_INGRESS_IDENTITY_DIR,
    ),
    HUB_EXPERIMENTS_OPERATOR_LOGINS: EnvValue.fromValue(
      EXPERIMENTS_OPERATOR_LOGIN,
    ),
  };
}

const LEGACY_DATA_PATH = "/data";
const LEGACY_SQLITE_PATH = `${LEGACY_DATA_PATH}/alert-dashboard.db`;
const LEGACY_TRACES_INDEX_PATH = `${LEGACY_DATA_PATH}/llm-traces-index.db`;

/**
 * One-shot read-only SQLite -> PostgreSQL cutover importer and parity verifier.
 * Runs after `prisma-migrate` while the Recreate strategy holds the legacy PVC
 * quiescent. Exits early once PostgreSQL holds the verified cutover marker.
 */
function sqliteImportContainer(
  hubEnv: Record<string, EnvValue>,
): FirstPartyInitContainer {
  return {
    name: "sqlite-import",
    image: IMAGE,
    command: ["/bin/sh", "-c"],
    args: [
      "cd /app/packages/alert-dashboard && bun src/infrastructure/migration/sqlite-import.ts",
    ],
    resources: {
      cpu: { request: Cpu.millis(50), limit: Cpu.millis(500) },
      memory: { request: Size.mebibytes(256), limit: Size.gibibytes(1) },
    },
    securityContext: restrictedContainer(1000),
    envVariables: {
      ...hubEnv,
      LEGACY_SQLITE_PATH: EnvValue.fromValue(LEGACY_SQLITE_PATH),
      LEGACY_TRACES_INDEX_PATH: EnvValue.fromValue(LEGACY_TRACES_INDEX_PATH),
      HOME: EnvValue.fromValue("/tmp"),
    },
  };
}

/** Applies the Incidents module's Prisma migrations before Hub starts. */
function incidentsMigrateContainer(
  incidentsEnv: Record<string, EnvValue>,
): FirstPartyInitContainer {
  return {
    name: "incidents-prisma-migrate",
    image: IMAGE,
    command: ["/bin/sh", "-c"],
    args: [
      "cd /app/packages/incidents && bunx --no-install prisma migrate deploy",
    ],
    resources: {
      cpu: { request: Cpu.millis(25), limit: Cpu.millis(250) },
      memory: { request: Size.mebibytes(64), limit: Size.mebibytes(256) },
    },
    securityContext: restrictedContainer(1000),
    envVariables: { ...incidentsEnv, HOME: EnvValue.fromValue("/tmp") },
  };
}

/** Applies the Security module's Prisma migrations before Hub starts. */
function securityMigrateContainer(
  securityEnv: Record<string, EnvValue>,
): FirstPartyInitContainer {
  return {
    name: "security-prisma-migrate",
    image: IMAGE,
    command: ["/bin/sh", "-c"],
    args: [
      "cd /app/packages/security && bunx --no-install prisma migrate deploy",
    ],
    resources: {
      cpu: { request: Cpu.millis(25), limit: Cpu.millis(250) },
      memory: { request: Size.mebibytes(64), limit: Size.mebibytes(256) },
    },
    securityContext: restrictedContainer(1000),
    envVariables: { ...securityEnv, HOME: EnvValue.fromValue("/tmp") },
  };
}

export type AlertDashboardDatabases = {
  readonly hub: SingleAppDatabase;
  readonly incidents: SingleAppDatabase;
  readonly security: SingleAppDatabase;
};

export function createAlertDashboardDeployment(
  chart: Chart,
  databases: AlertDashboardDatabases,
  agentsEnabled = AGENTS_ACTIVE,
) {
  const {
    hub: hubDatabase,
    incidents: incidentsDatabase,
    security: securityDatabase,
  } = databases;
  const web = new FirstPartyWebService(chart, "alert-dashboard-web-service", {
    name: "alert-dashboard",
    port: 7341,
    probes: {
      live: "/healthz",
      ready: "/readyz",
      startup: { failureThreshold: 18 },
    },
    deployment: {
      metadata: { labels: { app: "alert-dashboard" } },
      strategy: DeploymentStrategy.recreate(),
      securityContext: { fsGroup: 1000 },
      ...(agentsEnabled ? { automountServiceAccountToken: false } : {}),
    },
    containers: () => {
      const credentials = onePasswordSecret(
        chart,
        "alert-dashboard-1p",
        "alert-dashboard",
      );
      const secret = Secret.fromSecretName(
        chart,
        "alert-dashboard-secret",
        credentials.name,
      );
      const haCredentials = onePasswordSecret(
        chart,
        "alert-dashboard-ha-1p",
        PROMETHEUS_VAULT_ITEM_ID,
      );
      const haSecret = Secret.fromSecretName(
        chart,
        "alert-dashboard-ha-secret",
        haCredentials.name,
      );
      const s3Credentials = seaweedfsS3.item(chart, "alert-dashboard-s3-1p");
      const s3Secret = Secret.fromSecretName(
        chart,
        "alert-dashboard-s3-secret",
        s3Credentials.name,
      );
      return {
        init: [
          {
            name: "prisma-migrate",
            image: IMAGE,
            command: ["/bin/sh", "-c"],
            args: [
              "cd /app/packages/alert-dashboard && bunx --no-install prisma migrate deploy",
            ],
            resources: {
              cpu: { request: Cpu.millis(25), limit: Cpu.millis(250) },
              memory: {
                request: Size.mebibytes(64),
                limit: Size.mebibytes(256),
              },
            },
            securityContext: restrictedContainer(1000),
            envVariables: {
              ...hubDatabase.env,
              HOME: EnvValue.fromValue("/tmp"),
            },
          },
          sqliteImportContainer(hubDatabase.env),
          incidentsMigrateContainer(incidentsDatabase.env),
          securityMigrateContainer(securityDatabase.env),
        ],
        server: {
          image: IMAGE,
          command: ["/bin/sh", "-c"],
          args: [
            "cd /app/packages/alert-dashboard && exec bun src/server/index.ts",
          ],
          resources: {
            cpu: { request: Cpu.millis(50), limit: Cpu.millis(500) },
            // Measured p95 working set (7d, 2026-10-31) sat at the old 512Mi
            // limit, which OOM-killed it 191 times in that week.
            memory: { request: Size.mebibytes(512), limit: Size.gibibytes(1) },
          },
          securityContext: restrictedContainer(1000),
          envVariables: {
            ...hubDatabase.env,
            ...incidentsDatabase.env,
            ...securityDatabase.env,
            HOME: EnvValue.fromValue("/tmp"),
            HOST: EnvValue.fromValue("0.0.0.0"),
            PORT: EnvValue.fromValue("7341"),
            TEMPORAL_BUGSINK_DSN: EnvValue.fromValue(
              `http://5631d27e8c23446cb988ff1c653fdb1c@${ERRORS_INGEST_ENDPOINT.host}:${String(ERRORS_INGEST_ENDPOINT.port)}/12`,
            ),
            BUGSINK_DSN: EnvValue.fromValue(
              `http://2a8abe289fff4fe183bb9c642f9f12fd@${ERRORS_INGEST_ENDPOINT.host}:${String(ERRORS_INGEST_ENDPOINT.port)}/40`,
            ),
            ALERTMANAGER_URL: EnvValue.fromValue(
              "http://prometheus-kube-prometheus-alertmanager.prometheus.svc.cluster.local:9093",
            ),
            GRAFANA_URL: EnvValue.fromValue(
              "http://prometheus-grafana.prometheus.svc.cluster.local:80",
            ),
            HOMEASSISTANT_URL: EnvValue.fromValue(
              "http://home-homeassistant-service.home.svc.cluster.local:8123",
            ),
            HOMEASSISTANT_TOKEN: EnvValue.fromSecretValue({
              secret: haSecret,
              key: "HOMEASSISTANT_TOKEN",
            }),
            PROMETHEUS_URL: EnvValue.fromValue(
              "http://prometheus-kube-prometheus-prometheus.prometheus:9090",
            ),
            TEMPO_URL: EnvValue.fromValue(
              "http://tempo.tempo.svc.cluster.local:3200",
            ),
            TRACKER_INTERNAL_URL: EnvValue.fromValue(TRACKER_ENDPOINT.url),
            ERRORS_INTERNAL_URL: EnvValue.fromValue(ERRORS_ADMIN_ENDPOINT.url),
            DELIVERY_INTERNAL_URL: EnvValue.fromValue(DELIVERY_ENDPOINT.url),
            DELIVERY_READ_TOKEN: EnvValue.fromSecretValue({
              secret,
              key: "DELIVERY_READ_TOKEN",
            }),
            ...seaweedfsS3.bucketEnv(
              "LLM_ARCHIVE_S3_BUCKET",
              "alert-dashboard",
            ),
            LLM_ARCHIVE_S3_PREFIX: EnvValue.fromValue("llm"),
            S3_ENDPOINT: EnvValue.fromValue(seaweedfsS3.endpoint),
            ...seaweedfsS3.credentialsEnv(s3Secret),
            ...flagsEnv({ deployment: "alert-dashboard/prod" }),
            MAIL_API_URL: EnvValue.fromValue(MAIL_API_ENDPOINT.url),
            ALERT_DASHBOARD_WEBHOOK_TOKEN: EnvValue.fromSecretValue({
              secret,
              key: "WEBHOOK_TOKEN",
            }),
            // Bearer token the Temporal ops-snapshot workflow presents on
            // /internal/v1/ops/snapshots and /internal/v1/digests/:kind. The
            // same value lives on the Temporal item.
            OPS_INGEST_TOKEN: EnvValue.fromSecretValue({
              secret,
              key: "OPS_INGEST_TOKEN",
            }),
            GRAFANA_API_KEY: EnvValue.fromSecretValue({
              secret,
              key: "GRAFANA_API_KEY",
            }),
            MAIL_API_TOKEN: EnvValue.fromSecretValue({
              secret,
              key: "MAIL_API_TOKEN",
            }),
            ...otelEnv("alert-dashboard"),
            TELEMETRY_ENABLED: EnvValue.fromValue("true"),
            ...experimentsEnv(chart),
            ...(agentsEnabled
              ? {
                  AGENTS_INTERNAL_URL: EnvValue.fromValue(AGENTS_ENDPOINT.url),
                  AGENTS_API_URL: EnvValue.fromValue(AGENTS_ENDPOINT.url),
                  AGENTS_HUB_TOKEN: EnvValue.fromSecretValue({
                    secret,
                    key: "AGENTS_HUB_TOKEN",
                  }),
                  AGENTS_SERVICE_TOKEN: EnvValue.fromSecretValue({
                    secret,
                    key: "AGENTS_SERVICE_TOKEN",
                  }),
                  AGENTS_INGRESS_IDENTITY_DIR: EnvValue.fromValue(
                    HUB_INGRESS_IDENTITY_DIR,
                  ),
                  AGENTS_OPERATOR_LOGINS: EnvValue.fromValue(
                    "shepherdjerred@gmail.com",
                  ),
                }
              : {}),
          },
        },
      };
    },
    tailscale: {
      probePath: "/healthz",
      // The product is Hub and `hub` is its only tailnet host.
      hosts: [
        { id: "alert-dashboard-hub-ingress", host: tailnetService("hub") },
      ],
    },
    policies: [
      {
        name: "alert-dashboard-app-netpol",
        selects: "app",
        ingress: [
          tailscaleIngressRule([7341]),
          prometheusIngressRule([7341]),
          blackboxProbeIngressRule(7341),
          {
            from: [alertmanagerPeer()],
            ports: [tcp(7341)],
          },
          {
            from: [nsPeer("temporal")],
            ports: [tcp(7341)],
          },
        ],
        egress: [
          {
            to: [
              {
                ...nsPeer("temporal"),
                podSelector: { matchLabels: { component: "promotion-worker" } },
              },
            ],
            ports: [tcp(7343)],
          },
          dnsEgressRule(),
          hubDatabase.egress,
          incidentsDatabase.egress,
          securityDatabase.egress,
          // Grafana, Alertmanager, and the ops series presets proxied from
          // Prometheus. NetworkPolicy matches the destination pod port, not
          // the Service's 80, 9090 or 9093: Grafana's named backend and the
          // same-pod authenticated gateways in front of the loopback servers.
          {
            to: [grafanaPeer()],
            ports: [
              { port: IntOrString.fromString("grafana"), protocol: "TCP" },
            ],
          },
          {
            to: [prometheusServerPeer()],
            ports: [tcp(PROMETHEUS_GATEWAY_PORT)],
          },
          {
            to: [alertmanagerPeer()],
            ports: [tcp(ALERTMANAGER_GATEWAY_PORT)],
          },
          flagsEgress(),
          {
            to: [ERRORS_INGEST_ENDPOINT.peer()],
            ports: [ERRORS_INGEST_ENDPOINT.tcp()],
          },
          {
            to: [ERRORS_ADMIN_ENDPOINT.peer()],
            ports: [ERRORS_ADMIN_ENDPOINT.tcp()],
          },
          {
            to: [TRACKER_ENDPOINT.peer()],
            ports: [TRACKER_ENDPOINT.tcp()],
          },
          {
            to: [DELIVERY_ENDPOINT.peer()],
            ports: [DELIVERY_ENDPOINT.tcp()],
          },
          {
            to: [MAIL_API_ENDPOINT.peer()],
            ports: [MAIL_API_ENDPOINT.tcp()],
          },
          homeAssistantEgressRule(),
          seaweedfsEgress(),
          {
            to: [nsPeer("tempo")],
            ports: [tcp(3200)],
          },
          otlpEgress(),
          ...(agentsEnabled || experimentsHubConfig.active
            ? [kubernetesApiEgressRule()]
            : []),
          ...(experimentsHubConfig.active
            ? [
                {
                  to: [EXPERIMENTS_INTERNAL_ENDPOINT.peer()],
                  ports: [EXPERIMENTS_INTERNAL_ENDPOINT.tcp()],
                },
              ]
            : []),
          ...(agentsEnabled
            ? [
                {
                  to: [AGENTS_ENDPOINT.peer()],
                  ports: [AGENTS_ENDPOINT.tcp()],
                },
              ]
            : []),
        ],
      },
    ],
  });
  // Retain the legacy SQLite PVC read-only for the one-shot cutover importer
  // during step 1; step 2 removes the PVC after live parity and Velero backup
  // verification pass.
  const legacySqliteVolume = new ZfsNvmeVolume(chart, "alert-dashboard-data", {
    storage: Size.gibibytes(64),
  });
  const sqliteSourceVolume = Volume.fromPersistentVolumeClaim(
    chart,
    "alert-dashboard-data-volume",
    legacySqliteVolume.claim,
  );
  const sqliteImport = web.deployment.initContainers.find(
    (container) => container.name === "sqlite-import",
  );
  if (sqliteImport === undefined) {
    throw new Error(
      "Expected sqlite-import init container on alert-dashboard Deployment",
    );
  }
  sqliteImport.mount(LEGACY_DATA_PATH, sqliteSourceVolume, { readOnly: true });

  if (agentsEnabled || experimentsHubConfig.active) {
    createTailscaleIngressObserver(web.deployment, {
      accountConstructId: "hub-experiments-ingress-observer-account",
      accountName: "hub-experiments-ingress-observer",
      roleName: "hub-experiments-ingress-observer",
      constructSuffix: "hub-experiments-ingress-observer",
      ingressNamespace: "alert-dashboard",
      ingressName: "alert-dashboard-alert-dashboard-hub-ingress-ingress",
      proxyNamespace: "tailscale",
      mountPath: HUB_INGRESS_IDENTITY_DIR,
    });
  }
  return web;
}
