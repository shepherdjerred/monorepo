import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import { Cpu, EnvValue } from "cdk8s-plus-31";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import {
  defineEndpoint,
  ERRORS_INGEST_ENDPOINT,
  LLM_GATEWAY_ENDPOINT,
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
import {
  dnsEgressRule,
  flagsEgress,
  llmGatewayEgress,
  nsPeer,
  otlpEgress,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";

/**
 * Activation gate. While it is false the chart publishes an inactive marker
 * and the root renders no Argo Application, so nothing deploys. Activating the
 * service is a reviewed change of its own: run `toolkit service activate antispam`.
 */
export const ANTISPAM_ACTIVE = false;

export const ANTISPAM_ENDPOINT = defineEndpoint({
  namespace: "antispam",
  app: "antispam",
  port: 7470,
  portName: "http",
});

export function createAntispamDeployment(chart: Chart) {
  const database = singleAppDatabase(chart, {
    app: "antispam",
    provision: true,
    userFlags: [],
  });
  const service = new FirstPartyWebService(chart, "antispam-web-service", {
    name: "antispam",
    port: ANTISPAM_ENDPOINT.port,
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
      const image = firstPartyImageRecipe("antispam");
      const securityContext = restrictedContainer(1000);
      return {
        init: [
          prismaMigrateInitContainer({
            image,
            securityContext,
            dbEnv: database.env,
            command: ["/usr/local/bin/antispam", "--migrate"],
          }),
        ],
        server: {
          image,
          securityContext,
          envVariables: {
            ...database.env,
            ...bunServerEnv(7470),
            ENVIRONMENT: EnvValue.fromValue("production"),
            ...flagsEnv({ deployment: "antispam/prod" }),
            ...telemetryEnv({ serviceName: "antispam" }),
            LLM_GATEWAY_URL: EnvValue.fromValue(LLM_GATEWAY_ENDPOINT.url),
            MAILBOX_URL: EnvValue.fromValue(
              "http://mailbox.mailbox.svc.cluster.local:7496",
            ),
            BUGSINK_DSN: EnvValue.fromValue(
              `http://419f5a52618ac2c094993ec589d6d101@${ERRORS_INGEST_ENDPOINT.host}:${String(ERRORS_INGEST_ENDPOINT.port)}/51`,
            ),
          },
          resources: {
            cpu: { request: Cpu.millis(25), limit: Cpu.millis(250) },
            memory: {
              request: Size.mebibytes(64),
              limit: Size.mebibytes(256),
            },
          },
        },
      };
    },
    serviceName: "antispam",
    tailscale: {
      probePath: "/readyz",
      hosts: [
        {
          id: "antispam-ingress",
          // Prepared service: activation declares "antispam" in
          // platform-model.json and replaces this with tailnetService("antispam").
          host: {
            host: "antispam",
            namespace: "antispam",
            exposure: "ingress",
          },
        },
      ],
    },
    policies: [
      {
        name: "antispam-app-netpol",
        selects: "app",
        ingress: [
          {
            from: [
              nsPeer("tailscale"),
              nsPeer("prometheus"),
              nsPeer("temporal"),
            ],
            ports: [tcp(ANTISPAM_ENDPOINT.port)],
          },
        ],
        egress: [
          dnsEgressRule(),
          database.egress,
          flagsEgress(),
          otlpEgress(),
          {
            to: [ERRORS_INGEST_ENDPOINT.peer()],
            ports: [ERRORS_INGEST_ENDPOINT.tcp()],
          },
          llmGatewayEgress(),
          {
            to: [nsPeer("mailbox")],
            ports: [tcp(7496)],
          },
        ],
      },
    ],
  });
  database.createClusterIngressPolicy(
    "antispam-postgresql-netpol",
    { app: "antispam" },
    { name: "antispam-postgresql-netpol" },
  );
  return service;
}
