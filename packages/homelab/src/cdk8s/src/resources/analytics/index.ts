import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import {
  Cpu,
  DeploymentStrategy,
  EnvValue,
  type ISecret,
  Pods,
  Secret,
  Service,
} from "cdk8s-plus-31";
import { publicHostname, tailnetService } from "homelab/src/platform-model.ts";
import { createCloudflareTunnelBinding } from "@shepherdjerred/homelab/cdk8s/src/misc/cloudflare-tunnel.ts";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import {
  ANALYTICS_ADMIN_ENDPOINT,
  ANALYTICS_INGEST_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import type { SingleAppDatabase } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import {
  errorsEnv,
  flagsEnv,
  otelEnv,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import {
  FirstPartyWebService,
  type FirstPartyInitContainer,
  type FirstPartyServerContainer,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/web-service.ts";
import {
  blackboxProbeIngressRule,
  cloudflareTunnelIngressRule,
  dnsEgressRule,
  errorsEgress,
  flagsEgress,
  nsPeer,
  otlpEgress,
  prometheusIngressRule,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";

/**
 * Activation gate. While it is false the chart publishes an inactive marker
 * and the root renders no Argo Application, so nothing deploys. Activating the
 * service is a reviewed change of its own: see the wiki how-to "Add a hosted
 * service".
 */
export const ANALYTICS_ACTIVE = true;

const ANALYTICS_UID = 1000;
const ANALYTICS_INTERNAL_AUTH_ITEM = "analytics-internal-auth";

function buildAnalyticsMigrateContainer(
  dbEnv: Record<string, EnvValue>,
): FirstPartyInitContainer {
  return {
    name: "prisma-migrate",
    image: firstPartyImageRecipe("analytics"),
    command: ["bunx", "--no-install", "prisma", "migrate", "deploy"],
    securityContext: restrictedContainer(ANALYTICS_UID),
    envVariables: { HOME: EnvValue.fromValue("/tmp"), ...dbEnv },
    resources: {
      memory: { request: Size.mebibytes(64), limit: Size.mebibytes(256) },
      cpu: { request: Cpu.millis(25), limit: Cpu.millis(250) },
    },
  };
}

function buildAnalyticsServerContainer(
  dbEnv: Record<string, EnvValue>,
  authSecret: ISecret,
): FirstPartyServerContainer {
  const runtimeEnv: Record<string, EnvValue> = {
    // Bun writes runtime state under $HOME; the root filesystem is
    // read-only, so HOME points at the writable emptyDir.
    HOME: EnvValue.fromValue("/tmp"),
    HOST: EnvValue.fromValue("0.0.0.0"),
    PORT: EnvValue.fromValue(String(ANALYTICS_ADMIN_ENDPOINT.port)),
    ANALYTICS_INGEST_PORT: EnvValue.fromValue(
      String(ANALYTICS_INGEST_ENDPOINT.port),
    ),
    ANALYTICS_INTERNAL_TOKEN: EnvValue.fromSecretValue({
      secret: authSecret,
      key: "ANALYTICS_INTERNAL_TOKEN",
    }),
    ...otelEnv("analytics"),
    ...flagsEnv({ deployment: "analytics/prod" }),
    ENVIRONMENT: EnvValue.fromValue("production"),
    ...errorsEnv({
      projectId: 27,
      publicKey: "8c0c295663c742dea50ac3311b5a9517",
    }),
    ...dbEnv,
  };
  return {
    image: firstPartyImageRecipe("analytics"),
    securityContext: restrictedContainer(ANALYTICS_UID),
    envVariables: runtimeEnv,
    resources: {
      memory: { request: Size.mebibytes(128), limit: Size.mebibytes(512) },
      cpu: { request: Cpu.millis(50), limit: Cpu.millis(500) },
    },
  };
}

export function createAnalyticsDeployment(
  chart: Chart,
  database: SingleAppDatabase,
) {
  const webService = new FirstPartyWebService(chart, "analytics-web-service", {
    name: ANALYTICS_ADMIN_ENDPOINT.app,
    port: ANALYTICS_ADMIN_ENDPOINT.port,
    probes: {
      live: "/healthz",
      ready: "/readyz",
      startup: { failureThreshold: 18 },
    },
    deployment: {
      metadata: { labels: { app: ANALYTICS_ADMIN_ENDPOINT.app } },
      strategy: DeploymentStrategy.recreate(),
      automountServiceAccountToken: false,
      securityContext: { fsGroup: ANALYTICS_UID },
    },
    containers: () => {
      const authItem = onePasswordSecret(
        chart,
        "analytics-internal-auth",
        ANALYTICS_INTERNAL_AUTH_ITEM,
      );
      const authSecret = Secret.fromSecretName(
        chart,
        "analytics-internal-auth-secret",
        authItem.name,
      );
      return {
        init: [buildAnalyticsMigrateContainer(database.env)],
        server: buildAnalyticsServerContainer(database.env, authSecret),
      };
    },
    serviceName: ANALYTICS_ADMIN_ENDPOINT.service,
    tailscale: {
      probePath: "/readyz",
      hosts: [
        {
          id: "analytics-ingress",
          host: tailnetService("analytics"),
        },
      ],
    },
    policies: [
      {
        name: "analytics-app-netpol",
        selects: "app",
        ingress: [
          prometheusIngressRule([ANALYTICS_ADMIN_ENDPOINT.port]),
          blackboxProbeIngressRule(ANALYTICS_ADMIN_ENDPOINT.port),
          {
            from: [
              nsPeer("tailscale"),
              {
                ...nsPeer("temporal"),
                podSelector: {
                  matchExpressions: [
                    {
                      key: "component",
                      operator: "In",
                      // infra-worker: Pinterest and invites sync, ops
                      // snapshot. discord-archive-worker: daily Discord
                      // Archive stats for guilds with publishAnalytics.
                      values: ["infra-worker", "discord-archive-worker"],
                    },
                  ],
                },
              },
            ],
            ports: [ANALYTICS_ADMIN_ENDPOINT.tcp()],
          },
          cloudflareTunnelIngressRule([ANALYTICS_INGEST_ENDPOINT.port]),
          blackboxProbeIngressRule(ANALYTICS_INGEST_ENDPOINT.port),
          {
            from: [{ namespaceSelector: {} }],
            ports: [ANALYTICS_INGEST_ENDPOINT.tcp()],
          },
        ],
        egress: [
          dnsEgressRule(),
          database.egress,
          flagsEgress(),
          otlpEgress(),
          errorsEgress(),
        ],
      },
    ],
  });

  const serverContainer = webService.deployment.containers[0];
  if (serverContainer === undefined) {
    throw new Error("Expected server container on analytics Deployment");
  }
  serverContainer.addPort({
    name: ANALYTICS_INGEST_ENDPOINT.portName,
    number: ANALYTICS_INGEST_ENDPOINT.port,
  });

  const ingestService = new Service(chart, "analytics-ingest-service", {
    metadata: { name: ANALYTICS_INGEST_ENDPOINT.service },
    selector: Pods.select(chart, "analytics-ingest-selector", {
      labels: { app: ANALYTICS_INGEST_ENDPOINT.app },
    }),
    ports: [
      {
        port: ANALYTICS_INGEST_ENDPOINT.port,
        name: ANALYTICS_INGEST_ENDPOINT.portName,
      },
    ],
  });

  createCloudflareTunnelBinding(chart, "analytics-cf-tunnel", {
    hostname: publicHostname("t.sjer.red"),
    serviceName: ingestService.name,
    port: ANALYTICS_INGEST_ENDPOINT.port,
    probePath: "/healthz",
    publicProbePath: "/healthz",
  });

  return webService;
}
