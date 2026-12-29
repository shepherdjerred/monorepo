import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import { Cpu, EnvValue, Pods, Secret, Service } from "cdk8s-plus-31";
import { analyticsCaptureDestination } from "@shepherdjerred/homelab/cdk8s/src/misc/analytics.ts";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import {
  ANALYTICS_INGEST_ENDPOINT,
  defineEndpoint,
  ERRORS_INGEST_ENDPOINT,
  ORANGE_INTERNAL_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import {
  prismaMigrateInitContainer,
  singleAppDatabase,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import {
  bunServerEnv,
  flagsEnv,
  telemetryEnv,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import { FirstPartyWebService } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/web-service.ts";
import { llmGatewayEnvVars } from "@shepherdjerred/homelab/cdk8s/src/misc/llm-provider-credentials.ts";
import {
  blackboxProbeIngressRule,
  cloudflareTunnelIngressRule,
  dnsEgressRule,
  errorsEgress,
  flagsEgress,
  llmGatewayEgress,
  nsPeer,
  otlpEgress,
  prometheusIngressRule,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { publicHostname, tailnetService } from "homelab/src/platform-model.ts";
import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";

/**
 * Activation gate. While it is false the chart publishes an inactive marker
 * and the root renders no Argo Application, so nothing deploys. Activating the
 * service is a reviewed change of its own: run `toolkit service activate orange`.
 */
export const ORANGE_ACTIVE = true;

export const ORANGE_ENDPOINT = defineEndpoint({
  namespace: "orange",
  app: "orange",
  port: 7450,
  portName: "http",
});

export const ORANGE_METRICS_PORT = 9470;

/** Public HTTPS upstream fetches excluding RFC1918, CGNAT/Tailscale, and link-local ranges. */
const PUBLIC_ORANGE_EGRESS_BLOCK_EXCEPTIONS = [
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "100.64.0.0/10",
  "169.254.0.0/16",
];

export function createOrangeDeployment(chart: Chart) {
  const database = singleAppDatabase(chart, {
    app: "orange",
    provision: true,
    userFlags: [],
  });
  const service = new FirstPartyWebService(chart, "orange-web-service", {
    name: "orange",
    port: ORANGE_ENDPOINT.port,
    metricsPort: ORANGE_METRICS_PORT,
    probes: {
      live: "/healthz",
      ready: "/readyz",
      startup: { failureThreshold: 18 },
    },
    deployment: {
      automountServiceAccountToken: false,
      dns: { options: [{ name: "ndots", value: "2" }] },
    },
    containers: () => {
      const secretsItem = onePasswordSecret(
        chart,
        "orange-secrets-1p",
        "orange",
        { name: "orange-secrets" },
      );
      const orangeSecret = Secret.fromSecretName(
        chart,
        "orange-secret-ref",
        secretsItem.name,
      );
      return {
        init: [
          prismaMigrateInitContainer({
            image: firstPartyImageRecipe("orange"),
            securityContext: restrictedContainer(1000),
            dbEnv: database.env,
            command: ["/usr/local/bin/orange", "--migrate"],
          }),
        ],
        server: {
          image: firstPartyImageRecipe("orange"),
          securityContext: restrictedContainer(1000),
          resources: {
            cpu: { request: Cpu.millis(25), limit: Cpu.millis(250) },
            memory: { request: Size.mebibytes(64), limit: Size.mebibytes(384) },
          },
          envVariables: {
            ...database.env,
            ...bunServerEnv(ORANGE_ENDPOINT.port),
            ORANGE_INTERNAL_PORT: EnvValue.fromValue(
              String(ORANGE_INTERNAL_ENDPOINT.port),
            ),
            ORANGE_METRICS_PORT: EnvValue.fromValue(
              String(ORANGE_METRICS_PORT),
            ),
            ORANGE_PUBLIC_ORIGIN: EnvValue.fromValue("https://orange.sjer.red"),
            ORANGE_COOKIE_ENCRYPTION_KEY: EnvValue.fromSecretValue({
              secret: orangeSecret,
              key: "ORANGE_COOKIE_ENCRYPTION_KEY",
            }),
            ORANGE_SESSION_HMAC_KEY: EnvValue.fromSecretValue({
              secret: orangeSecret,
              key: "ORANGE_SESSION_HMAC_KEY",
            }),
            ORANGE_MACHINE_TOKEN: EnvValue.fromSecretValue({
              secret: orangeSecret,
              key: "ORANGE_MACHINE_TOKEN",
            }),
            ANALYTICS_INGEST_URL: EnvValue.fromValue(
              ANALYTICS_INGEST_ENDPOINT.url,
            ),
            ANALYTICS_SITE_KEY: EnvValue.fromValue("orange"),
            ANALYTICS_WRITE_TOKEN: EnvValue.fromValue(
              analyticsCaptureDestination().projectToken,
            ),
            ENVIRONMENT: EnvValue.fromValue("production"),
            ...flagsEnv({ deployment: "orange/prod" }),
            ...llmGatewayEnvVars(orangeSecret, "orange"),
            ...telemetryEnv({ serviceName: "orange" }),
            BUGSINK_DSN: EnvValue.fromValue(
              `http://6a2c436f2c506818562018770a51fb47@${ERRORS_INGEST_ENDPOINT.host}:${String(ERRORS_INGEST_ENDPOINT.port)}/49`,
            ),
          },
        },
      };
    },
    serviceName: "orange",
    cloudflare: {
      id: "orange-cf-tunnel",
      hostname: publicHostname("orange.sjer.red"),
      probePath: "/readyz",
    },
    tailscale: {
      probePath: "/readyz",
      hosts: [
        {
          id: "orange-ingress",
          host: tailnetService("orange"),
        },
      ],
    },
    policies: [
      {
        name: "orange-app-netpol",
        selects: "app",
        ingress: [
          cloudflareTunnelIngressRule([ORANGE_ENDPOINT.port]),
          {
            from: [nsPeer("tailscale")],
            ports: [tcp(ORANGE_ENDPOINT.port)],
          },
          blackboxProbeIngressRule(ORANGE_ENDPOINT.port),
          prometheusIngressRule([ORANGE_METRICS_PORT]),
          {
            from: [
              {
                ...nsPeer("temporal"),
                podSelector: { matchLabels: { component: "repo-worker" } },
              },
            ],
            ports: [ORANGE_INTERNAL_ENDPOINT.tcp()],
          },
        ],
        egress: [
          dnsEgressRule(),
          database.egress,
          flagsEgress(),
          llmGatewayEgress(),
          otlpEgress(),
          errorsEgress(),
          {
            to: [ANALYTICS_INGEST_ENDPOINT.peer()],
            ports: [ANALYTICS_INGEST_ENDPOINT.tcp()],
          },
          {
            to: [
              {
                ipBlock: {
                  cidr: "0.0.0.0/0",
                  except: PUBLIC_ORANGE_EGRESS_BLOCK_EXCEPTIONS,
                },
              },
            ],
            ports: [tcp(443)],
          },
        ],
      },
    ],
  });

  const serverContainer = service.deployment.containers[0];
  if (serverContainer === undefined) {
    throw new Error("Orange is missing its server container");
  }
  serverContainer.addPort({
    name: ORANGE_INTERNAL_ENDPOINT.portName,
    number: ORANGE_INTERNAL_ENDPOINT.port,
  });

  new Service(chart, "orange-internal-service", {
    metadata: { name: ORANGE_INTERNAL_ENDPOINT.service },
    selector: Pods.select(chart, "orange-internal-selector", {
      labels: { app: ORANGE_INTERNAL_ENDPOINT.app },
    }),
    ports: [
      {
        name: ORANGE_INTERNAL_ENDPOINT.portName,
        port: ORANGE_INTERNAL_ENDPOINT.port,
      },
    ],
  });

  database.createClusterIngressPolicy(
    "orange-postgresql-netpol",
    { app: "orange" },
    { name: "orange-postgresql-netpol" },
  );
  return service;
}
