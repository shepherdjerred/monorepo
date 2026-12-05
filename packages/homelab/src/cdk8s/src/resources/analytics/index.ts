import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import {
  Cpu,
  DeploymentStrategy,
  EnvValue,
  Pods,
  Service,
} from "cdk8s-plus-31";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import {
  ANALYTICS_ADMIN_ENDPOINT,
  ANALYTICS_INGEST_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import type { SingleAppDatabase } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import {
  FirstPartyWebService,
  type FirstPartyInitContainer,
  type FirstPartyServerContainer,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/web-service.ts";
import {
  blackboxProbeIngressRule,
  cloudflareTunnelIngressRule,
  dnsEgressRule,
  flagsEgress,
  nsPeer,
  otlpEgress,
  prometheusIngressRule,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { OTLP_GATEWAY_BASE_URL } from "@shepherdjerred/homelab/cdk8s/src/misc/otlp.ts";
import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";

/**
 * Activation gate. While it is false the chart publishes an inactive marker
 * and the root renders no Argo Application, so nothing deploys. Activating the
 * service is a reviewed change of its own: see the wiki how-to "Add a hosted
 * service".
 */
export const ANALYTICS_ACTIVE = false;

const ANALYTICS_UID = 1000;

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
    OTEL_EXPORTER_OTLP_ENDPOINT: EnvValue.fromValue(OTLP_GATEWAY_BASE_URL),
    ENVIRONMENT: EnvValue.fromValue("production"),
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
    containers: () => ({
      init: [buildAnalyticsMigrateContainer(database.env)],
      server: buildAnalyticsServerContainer(database.env),
    }),
    serviceName: ANALYTICS_ADMIN_ENDPOINT.service,
    tailscale: {
      probePath: "/readyz",
      hosts: [
        {
          id: "analytics-ingress",
          // A prepared service renders nothing, so the platform model cannot
          // declare its tailnet name yet. Activation declares "analytics" in
          // platform-model.json and replaces this with tailnetService("analytics").
          host: {
            host: "analytics",
            namespace: "analytics",
            exposure: "ingress",
          },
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
                podSelector: { matchLabels: { component: "infra-worker" } },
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
        egress: [dnsEgressRule(), database.egress, flagsEgress(), otlpEgress()],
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

  new Service(chart, "analytics-ingest-service", {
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

  return webService;
}
