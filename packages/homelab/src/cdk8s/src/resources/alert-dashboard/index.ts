import {
  buildAlertDashboardNetworkPolicy,
  type AlertDashboardDatabases,
} from "@shepherdjerred/homelab/cdk8s/src/resources/alert-dashboard/network-policy.ts";
import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { hubMergeResources } from "@shepherdjerred/homelab/cdk8s/src/resources/merge/hub.ts";
import {
  MERGE_RELEASE,
  type MergeRelease,
} from "@shepherdjerred/ops-model/merge-release.ts";
import { tailnetService } from "homelab/src/platform-model.ts";
import type { Chart } from "cdk8s";
import {
  Cpu,
  DeploymentStrategy,
  EnvValue,
  PercentOrAbsolute,
  Secret,
} from "cdk8s-plus-31";
import { Size } from "cdk8s";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import {
  AGENTS_ENDPOINT,
  BROWSER_ENDPOINT,
  DELIVERY_ENDPOINT,
  ERRORS_ADMIN_ENDPOINT,
  EXPERIMENTS_INTERNAL_ENDPOINT,
  LLM_GATEWAY_ENDPOINT,
  MAIL_API_ENDPOINT,
  TRACKER_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import {
  errorsEnv,
  flagsEnv,
  inClusterErrorsDsn,
  otelEnv,
  seaweedfsS3,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import {
  type FirstPartyInitContainer,
  FirstPartyWebService,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/web-service.ts";
import { PROMETHEUS_VAULT_ITEM_ID } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/prometheus-resources.ts";
import { createTailscaleIngressObserver } from "@shepherdjerred/homelab/cdk8s/src/misc/tailscale-ingress-observer.ts";
import {
  experimentsHubConfig,
  EXPERIMENTS_OPERATOR_LOGIN,
} from "@shepherdjerred/homelab/cdk8s/src/resources/experiments/index.ts";
import { AGENTS_ACTIVE } from "@shepherdjerred/homelab/cdk8s/src/resources/agents/index.ts";
import {
  SUPPORT_ACTIVE,
  supportHubToken,
} from "@shepherdjerred/homelab/cdk8s/src/resources/support/index.ts";
import {
  BROWSER_ACTIVE,
  BROWSER_VAULT_ITEM,
} from "@shepherdjerred/homelab/cdk8s/src/resources/browser/index.ts";
import { llmGatewayToken } from "@shepherdjerred/homelab/cdk8s/src/misc/llm/gateway-tokens.ts";

const IMAGE = firstPartyImageRecipe("alert-dashboard");
const HUB_INGRESS_IDENTITY_DIR = "/var/run/hub-experiments-ingress";

/** Builds one Prisma migration init container for a Hub database module. */
function prismaMigrateContainer(options: {
  readonly image: string;
  readonly name: string;
  readonly migrateFlag:
    | "--migrate"
    | "--migrate-incidents"
    | "--migrate-security";
  readonly env: Record<string, EnvValue>;
}): FirstPartyInitContainer {
  return {
    name: options.name,
    image: options.image,
    command: ["/usr/local/bin/alert-dashboard", options.migrateFlag],
    resources: {
      cpu: { request: Cpu.millis(25), limit: Cpu.millis(250) },
      memory: { request: Size.mebibytes(64), limit: Size.mebibytes(256) },
    },
    securityContext: restrictedContainer(1000),
    envVariables: { ...options.env, HOME: EnvValue.fromValue("/tmp") },
  };
}

function supportEnv(
  chart: Chart,
  active: boolean = SUPPORT_ACTIVE,
): Record<string, EnvValue> {
  return active ? { SUPPORT_HUB_TOKEN: supportHubToken(chart) } : {};
}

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

function llmGatewayEnv(chart: Chart): Record<string, EnvValue> {
  return {
    LLM_GATEWAY_URL: EnvValue.fromValue(LLM_GATEWAY_ENDPOINT.url),
    LLM_GATEWAY_ADMIN_TOKEN: llmGatewayToken(
      chart,
      "hub-llm-gateway-admin",
      "ADMIN_TOKEN",
    ),
    LLM_GATEWAY_INGRESS_IDENTITY_DIR: EnvValue.fromValue(
      HUB_INGRESS_IDENTITY_DIR,
    ),
    LLM_GATEWAY_OPERATOR_LOGINS: EnvValue.fromValue(EXPERIMENTS_OPERATOR_LOGIN),
  };
}

function browserHubEnv(
  chart: Chart,
  browserEnabled: boolean,
): Record<string, EnvValue> {
  if (!browserEnabled) return {};
  const secret = Secret.fromSecretName(
    chart,
    "hub-browser-auth-secret",
    onePasswordSecret(chart, "hub-browser-auth", BROWSER_VAULT_ITEM).name,
  );
  return {
    BROWSER_INTERNAL_URL: EnvValue.fromValue(BROWSER_ENDPOINT.url),
    BROWSER_HUB_TOKEN: EnvValue.fromSecretValue({
      secret,
      key: "BROWSER_TOKEN_HUB",
    }),
    BROWSER_INGRESS_IDENTITY_DIR: EnvValue.fromValue(HUB_INGRESS_IDENTITY_DIR),
    BROWSER_OPERATOR_LOGINS: EnvValue.fromValue(EXPERIMENTS_OPERATOR_LOGIN),
  };
}

function buildHubContainers(
  chart: Chart,
  databases: AlertDashboardDatabases,
  features: {
    readonly agentsEnabled: boolean;
    readonly browserEnabled: boolean;
  },
  merge: ReturnType<typeof hubMergeResources>,
) {
  const { agentsEnabled, browserEnabled } = features;
  const {
    hub: hubDatabase,
    incidents: incidentsDatabase,
    security: securityDatabase,
  } = databases;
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
      prismaMigrateContainer({
        image: IMAGE,
        name: "prisma-migrate",
        migrateFlag: "--migrate",
        env: hubDatabase.env,
      }),
      prismaMigrateContainer({
        image: IMAGE,
        name: "incidents-prisma-migrate",
        migrateFlag: "--migrate-incidents",
        env: incidentsDatabase.env,
      }),
      prismaMigrateContainer({
        image: IMAGE,
        name: "security-prisma-migrate",
        migrateFlag: "--migrate-security",
        env: securityDatabase.env,
      }),
      ...merge.init,
    ],
    server: {
      image: IMAGE,
      resources: {
        // Steady-state CPU reached ~328m against the old 500m limit
        // (25m post-overcommit request), throttling /healthz and /readyz
        // probes into exit-137 liveness restarts.
        cpu: { request: Cpu.millis(250), limit: Cpu.millis(2000) },
        // Measured p95 working set (7d, 2026-10-31) sat at the old 512Mi
        // limit, which OOM-killed it 191 times in that week.
        memory: { request: Size.mebibytes(512), limit: Size.gibibytes(1) },
      },
      securityContext: restrictedContainer(1000),
      envVariables: {
        ...hubDatabase.env,
        ...incidentsDatabase.env,
        ...securityDatabase.env,
        ...merge.env,
        HOME: EnvValue.fromValue("/tmp"),
        HOST: EnvValue.fromValue("0.0.0.0"),
        PORT: EnvValue.fromValue("7341"),
        TEMPORAL_ERRORS_DSN: EnvValue.fromValue(
          inClusterErrorsDsn(12, "5631d27e8c23446cb988ff1c653fdb1c"),
        ),
        TEMPORAL_BUGSINK_DSN: EnvValue.fromValue(
          inClusterErrorsDsn(12, "5631d27e8c23446cb988ff1c653fdb1c"),
        ),
        ...errorsEnv({
          projectId: 40,
          publicKey: "2a8abe289fff4fe183bb9c642f9f12fd",
        }),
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
        ...seaweedfsS3.bucketEnv("LLM_ARCHIVE_S3_BUCKET", "alert-dashboard"),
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
        ...supportEnv(chart),
        ...llmGatewayEnv(chart),
        ...browserHubEnv(chart, browserEnabled),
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
}

export function createAlertDashboardDeployment(
  chart: Chart,
  databases: AlertDashboardDatabases,
  options: {
    agentsEnabled?: boolean;
    browserEnabled?: boolean;
    merge?: MergeRelease;
  } = {},
) {
  const agentsEnabled = options.agentsEnabled ?? AGENTS_ACTIVE;
  const browserEnabled = options.browserEnabled ?? BROWSER_ACTIVE;
  const mergeRelease = options.merge ?? MERGE_RELEASE;
  const merge = hubMergeResources(chart, mergeRelease);
  const web = new FirstPartyWebService(chart, "alert-dashboard-web-service", {
    name: "alert-dashboard",
    port: 7341,
    probes: {
      live: "/healthz",
      ready: "/readyz",
      // Rail-status and /metrics fan-outs can briefly stall the Bun event loop
      // past kubelet's 1s default timeout under multi-agent load.
      timeoutSeconds: 5,
      startup: { failureThreshold: 18 },
    },
    deployment: {
      metadata: { labels: { app: "alert-dashboard" } },
      // Surge one pod so the outgoing instance serves until the replacement is
      // Ready, preventing rollout ECONNREFUSED errors in Temporal collectors.
      // Safe after PG18 migration #6395: Hub's containers mount no local PVC.
      strategy: DeploymentStrategy.rollingUpdate({
        maxSurge: PercentOrAbsolute.absolute(1),
        maxUnavailable: PercentOrAbsolute.absolute(0),
      }),
      securityContext: { fsGroup: 1000 },
      ...(agentsEnabled ? { automountServiceAccountToken: false } : {}),
    },
    containers: () =>
      buildHubContainers(
        chart,
        databases,
        { agentsEnabled, browserEnabled },
        merge,
      ),
    tailscale: {
      probePath: "/healthz",
      // The product is Hub and `hub` is its only tailnet host.
      hosts: [
        { id: "alert-dashboard-hub-ingress", host: tailnetService("hub") },
      ],
    },
    policies: [
      buildAlertDashboardNetworkPolicy(
        databases,
        { agentsEnabled, browserEnabled },
        merge,
        mergeRelease,
      ),
    ],
  });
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
