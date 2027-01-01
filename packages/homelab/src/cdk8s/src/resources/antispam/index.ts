import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import { Cpu, EnvValue, Secret } from "cdk8s-plus-31";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import {
  defineEndpoint,
  ERRORS_INGEST_ENDPOINT,
  LLM_GATEWAY_ENDPOINT,
  MAIL_API_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import {
  prismaMigrateInitContainer,
  singleAppDatabase,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import {
  bunServerEnv,
  errorsEnv,
  flagsEnv,
  telemetryEnv,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import { FirstPartyWebService } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/web-service.ts";
import {
  blackboxProbeIngressRule,
  dnsEgressRule,
  externalHttpsEgressRule,
  flagsEgress,
  llmGatewayEgress,
  nsPeer,
  otlpEgress,
  prometheusIngressRule,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { tailnetService } from "homelab/src/platform-model.ts";
import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";

export const ANTISPAM_ENDPOINT = defineEndpoint({
  namespace: "antispam",
  app: "antispam",
  port: 7470,
  portName: "http",
});

export function createAntispamDeployment(chart: Chart) {
  const mailboxCredentialsItem = onePasswordSecret(
    chart,
    "antispam-mailbox-credentials",
    "Mailbox-Automation",
    { name: "antispam-mailbox-credentials" },
  );
  const mailboxCredentialsSecret = Secret.fromSecretName(
    chart,
    "antispam-mailbox-credentials-secret",
    mailboxCredentialsItem.name,
  );
  const llmGatewayItem = onePasswordSecret(
    chart,
    "antispam-llm-gateway",
    "antispam-llm-gateway",
    { name: "antispam-llm-gateway" },
  );
  const llmGatewaySecret = Secret.fromSecretName(
    chart,
    "antispam-llm-gateway-secret",
    llmGatewayItem.name,
  );
  const reportingItem = onePasswordSecret(
    chart,
    "antispam-reporting",
    "antispam-reporting",
    { name: "antispam-reporting" },
  );
  const reportingSecret = Secret.fromSecretName(
    chart,
    "antispam-reporting-secret",
    reportingItem.name,
  );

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
            LLM_GATEWAY_API_KEY: EnvValue.fromSecretValue({
              secret: llmGatewaySecret,
              key: "LLM_GATEWAY_API_KEY",
            }),
            MAILBOX_URL: EnvValue.fromValue(
              "http://mailbox.mailbox.svc.cluster.local:7496",
            ),
            MAILBOX_TOKEN: EnvValue.fromSecretValue({
              secret: mailboxCredentialsSecret,
              key: "MAILBOX_ANTISPAM_TOKEN",
            }),
            MAIL_API_URL: EnvValue.fromValue(MAIL_API_ENDPOINT.url),
            MAIL_API_TOKEN: EnvValue.fromSecretValue({
              secret: reportingSecret,
              key: "MAIL_API_TOKEN",
            }),
            SPAMCOP_SUBMIT_ADDRESS: EnvValue.fromSecretValue({
              secret: reportingSecret,
              key: "SPAMCOP_SUBMIT_ADDRESS",
            }),
            ABUSEIPDB_API_KEY: EnvValue.fromSecretValue({
              secret: reportingSecret,
              key: "ABUSEIPDB_API_KEY",
            }),
            ...errorsEnv({
              projectId: 51,
              publicKey: "419f5a52618ac2c094993ec589d6d101",
            }),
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
          host: tailnetService("antispam"),
        },
      ],
    },
    policies: [
      {
        name: "antispam-app-netpol",
        selects: "app",
        ingress: [
          prometheusIngressRule([ANTISPAM_ENDPOINT.port]),
          blackboxProbeIngressRule(ANTISPAM_ENDPOINT.port),
          {
            from: [
              nsPeer("tailscale"),
              {
                ...nsPeer("temporal"),
                podSelector: { matchLabels: { component: "infra-worker" } },
              },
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
          externalHttpsEgressRule(),
          {
            to: [MAIL_API_ENDPOINT.peer()],
            ports: [MAIL_API_ENDPOINT.tcp()],
          },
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
